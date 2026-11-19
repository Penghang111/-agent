/**
 * `save_csv` tool — write rows to a local CSV file.
 *
 * RFC 4180-style quoting (CRLF line endings). Rows may be objects (columns are
 * derived from keys or supplied explicitly) or positional arrays. No network
 * I/O; the only side effect is the file write.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'

export const SAVE_CSV_TOOL_NAME = 'save_csv'
export const DEFAULT_CSV_DELIMITER = ','

export const SAVE_CSV_DESCRIPTION =
  'Write an array of rows to a local CSV file using RFC 4180 quoting and CRLF ' +
  'line endings. `rows` contains objects (columns come from `columns` or from ' +
  'the union of object keys) or positional arrays (provide `columns` to write ' +
  'a header). `path` is resolved against the host-configured working directory ' +
  'unless absolute; missing parent directories are created. `delimiter` is one ' +
  'character (default ","), and `includeHeader` defaults to true when columns ' +
  'are known. Cells are stringified; objects/arrays become JSON and ' +
  'null/undefined become empty. Returns { path, rows, columns, bytes }. It only ' +
  'writes local files — use fetch_page/parse_html to gather data first.'

const MAX_DELIMITER_LENGTH = 1

export interface SaveCsvInput {
  readonly rows: readonly (
    | Readonly<Record<string, unknown>>
    | readonly unknown[]
  )[]
  readonly path: string
  readonly columns?: readonly string[]
  readonly delimiter?: string
  readonly includeHeader?: boolean
}

export interface SaveCsvOutput {
  /** Absolute path written. */
  readonly path: string
  /** Data row count, excluding the header. */
  readonly rows: number
  readonly columns: readonly string[]
  /** UTF-8 bytes written. */
  readonly bytes: number
}

export interface SaveCsvOptions {
  /** Base directory for relative paths; defaults to process.cwd(). */
  readonly cwd?: string
}

/** Create the `save_csv` tool. */
export function createSaveCsvTool(options: SaveCsvOptions = {}): ToolDefinition {
  const cwd = options.cwd ?? process.cwd()

  return defineTool<SaveCsvInput, SaveCsvOutput>({
    name: SAVE_CSV_TOOL_NAME,
    description: SAVE_CSV_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          description:
            'Rows as objects (keyed) or arrays (positional); all rows must use the same shape.',
          items: {
            oneOf: [
              { type: 'object', additionalProperties: true },
              { type: 'array' },
            ],
          },
        },
        path: {
          type: 'string',
          description: 'Target file path; relative paths use the configured cwd.',
        },
        columns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Explicit column order; required for array rows to emit a header.',
        },
        delimiter: {
          type: 'string',
          description: 'Single-character delimiter (default ",").',
        },
        includeHeader: {
          type: 'boolean',
          description: 'Whether to write a header row (defaults to true when columns are known).',
        },
      },
      required: ['rows', 'path'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      if (!Array.isArray(input.rows)) {
        throw new Error('save_csv requires a "rows" array')
      }

      const target = requirePath(input.path)
      const absolutePath = isAbsolute(target) ? target : resolve(cwd, target)
      const delimiter = parseDelimiter(input.delimiter)
      const explicitColumns = parseColumns(input.columns)

      const { columns, dataRows } = normalizeRows(
        input.rows,
        explicitColumns,
      )
      const includeHeader =
        input.includeHeader === undefined
          ? columns.length > 0
          : input.includeHeader
      if (typeof includeHeader !== 'boolean') {
        throw new Error('save_csv "includeHeader" must be a boolean')
      }
      if (includeHeader && columns.length === 0) {
        throw new Error(
          'save_csv needs "columns" to write a header for positional rows',
        )
      }

      const lines: string[] = []
      if (includeHeader) {
        lines.push(columns.map((column) => escapeCsv(column, delimiter)).join(delimiter))
      }
      for (const row of dataRows) {
        lines.push(row.map((value) => escapeCsv(value, delimiter)).join(delimiter))
      }
      const content = lines.length === 0 ? '' : `${lines.join('\r\n')}\r\n`

      throwIfAborted(ctx.signal)
      try {
        await mkdir(dirname(absolutePath), { recursive: true })
        throwIfAborted(ctx.signal)
        await writeFile(absolutePath, content, { encoding: 'utf8' })
      } catch (error) {
        if (ctx.signal.aborted) throwIfAborted(ctx.signal)
        throw new Error(
          `save_csv could not write "${absolutePath}": ${errorMessage(error)}`,
        )
      }
      throwIfAborted(ctx.signal)

      return {
        path: absolutePath,
        rows: dataRows.length,
        columns,
        bytes: Buffer.byteLength(content, 'utf8'),
      }
    },
  })
}

interface NormalizedRows {
  readonly columns: readonly string[]
  readonly dataRows: readonly (readonly string[])[]
}

function normalizeRows(
  rows: SaveCsvInput['rows'],
  explicitColumns: readonly string[] | undefined,
): NormalizedRows {
  const sourceRows: readonly unknown[] = rows
  const first = sourceRows[0]

  if (first === undefined) {
    return {
      columns: explicitColumns ?? [],
      dataRows: [],
    }
  }

  const usesObjects = isPlainObject(first)
  if (!usesObjects && !Array.isArray(first)) {
    throw new Error(
      'save_csv rows must be objects or arrays, not primitives',
    )
  }

  for (const row of sourceRows) {
    if (usesObjects && !isPlainObject(row)) {
      throw new Error('save_csv rows must all be objects or all be arrays')
    }
    if (!usesObjects && !Array.isArray(row)) {
      throw new Error('save_csv rows must all be objects or all be arrays')
    }
  }

  if (usesObjects) {
    const objectRows = sourceRows as readonly Readonly<Record<string, unknown>>[]
    const columns =
      explicitColumns ?? collectObjectColumns(objectRows)
    return {
      columns,
      dataRows: objectRows.map((row) =>
        columns.map((column) => formatCell(row[column])),
      ),
    }
  }

  const arrayRows = sourceRows as readonly (readonly unknown[])[]
  const width = explicitColumns?.length ?? maxRowWidth(arrayRows)
  return {
    columns: explicitColumns ?? [],
    dataRows: arrayRows.map((row) =>
      Array.from({ length: width }, (_, index) => formatCell(row[index])),
    ),
  }
}

function collectObjectColumns(
  rows: readonly Readonly<Record<string, unknown>>[],
): string[] {
  const seen = new Set<string>()
  const columns: string[] = []
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue
      seen.add(key)
      columns.push(key)
    }
  }
  if (columns.length === 0) {
    throw new Error('save_csv could not derive any columns from the rows')
  }
  return columns
}

function maxRowWidth(rows: readonly (readonly unknown[])[]): number {
  let width = 0
  for (const row of rows) width = Math.max(width, row.length)
  return width
}

function formatCell(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value)
  }

  try {
    const json = JSON.stringify(value)
    return json === undefined ? '' : json
  } catch {
    throw new Error('save_csv cannot serialize a non-JSON cell value')
  }
}

function escapeCsv(value: string, delimiter: string): string {
  if (
    value.includes('"') ||
    value.includes(delimiter) ||
    value.includes('\r') ||
    value.includes('\n')
  ) {
    return `"${value.replaceAll('"', '""')}"`
  }
  return value
}

function requirePath(value: unknown): string {
  const path = typeof value === 'string' ? value.trim() : ''
  if (path.length === 0) {
    throw new Error('save_csv requires a non-empty "path" string')
  }
  if (path.includes('\0')) {
    throw new Error('save_csv "path" must not contain NUL bytes')
  }
  return path
}

function parseDelimiter(value: unknown): string {
  if (value === undefined) return DEFAULT_CSV_DELIMITER
  if (typeof value !== 'string' || value.length !== MAX_DELIMITER_LENGTH) {
    throw new Error('save_csv "delimiter" must be a single character')
  }
  if (value === '"' || value === '\r' || value === '\n') {
    throw new Error('save_csv "delimiter" must not be a quote or newline')
  }
  return value
}

function parseColumns(
  value: unknown,
): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new Error('save_csv "columns" must be an array of strings')
  }
  const seen = new Set<string>()
  const columns = value.map((column) => {
    if (typeof column !== 'string' || column.length === 0) {
      throw new Error('save_csv "columns" must contain non-empty strings')
    }
    if (seen.has(column)) {
      throw new Error(`save_csv duplicate column "${column}"`)
    }
    seen.add(column)
    return column
  })
  return columns
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
