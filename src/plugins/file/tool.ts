/**
 * Controlled project file tools: read_file / write_file.
 *
 * Paths are locked to the project root, extensions are whitelisted, sensitive
 * names are refused, and reads/writes are bounded. No shell, no automatic
 * directory creation, no .env/credential access.
 */

import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { defineTool } from '../../core/tools'
import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { throwIfAborted } from '../../utils'

export const READ_FILE_TOOL_NAME = 'read_file'
export const WRITE_FILE_TOOL_NAME = 'write_file'
export const DEFAULT_FILE_ROOT = '/root/agent-harness'
export const DEFAULT_READ_CHARS = 8000
export const DEFAULT_READ_CHARS_LIMIT = 20000
export const DEFAULT_MAX_FILE_BYTES = 200_000

const ALLOWED_EXTENSIONS = new Set([
  '.json',
  '.md',
  '.ts',
  '.txt',
  '.yml',
  '.yaml',
])

const SENSITIVE_PATTERN = /(\.env|key|secret|token|credential|password)/i

export const READ_FILE_DESCRIPTION =
  'Read a text file inside the host-configured working directory. Use this ' +
  'when the user asks to inspect configuration, documentation, or generated ' +
  'data. Only text-like extensions allowed by the host are accepted. It ' +
  'refuses .env and any path whose name contains ' +
  'key/secret/token/credential/password, and rejects paths outside the working ' +
  'directory. Returns { path, content, truncated }; content is capped ' +
  '(default 8000 chars, hard limit 20000).'

export const WRITE_FILE_DESCRIPTION =
  'Create or overwrite a text file inside the host-configured working ' +
  'directory. Use this when the user asks to modify configuration, ' +
  'documentation, or answer/data files. Only text-like extensions allowed by ' +
  'the host are accepted; .env and paths containing ' +
  'key/secret/token/credential/password are refused, as are paths outside the ' +
  'working directory. The parent directory must already exist (no multi-level ' +
  'mkdir). Returns { path, bytes, created }.'

export interface ReadFileInput {
  readonly path: string
}

export interface ReadFileOutput {
  readonly path: string
  readonly content: string
  readonly truncated: boolean
}

export interface WriteFileInput {
  readonly path: string
  readonly content: string
}

export interface WriteFileOutput {
  readonly path: string
  readonly bytes: number
  readonly created: boolean
}

export interface FileToolOptions {
  /** Production default is the fixed project root; tests may inject a temp root. */
  readonly rootDir?: string
  readonly maxReadChars?: number
  readonly maxReadCharsLimit?: number
  readonly maxFileBytes?: number
  /**
   * Extensions the tools accept, with or without the leading dot. Defaults to
   * the project-config set; the bench preset broadens it for answer files.
   */
  readonly allowedExtensions?: readonly string[]
}

interface FileContext {
  readonly root: string
  readonly rootReal: string
  readonly maxReadChars: number
  readonly maxFileBytes: number
  readonly allowedExtensions: ReadonlySet<string>
}

interface SafePath {
  readonly resolved: string
  readonly relativePath: string
}

export function createReadFileTool(
  options: FileToolOptions = {},
): ToolDefinition {
  const context = createContext(options)
  return defineTool<ReadFileInput, ReadFileOutput>({
    name: READ_FILE_TOOL_NAME,
    description: READ_FILE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Project-relative path, e.g. recipes/books.json.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      throwIfAborted(ctx.signal)
      const safe = resolveSafeInput(context, input.path)
      const stats = safeStats(safe.resolved)
      if (!stats.isFile()) throw new Error('read_file path is not a regular file')
      assertNotSymlink(safe.resolved)
      assertRealInside(context, safe.resolved)
      if (stats.size > context.maxFileBytes) {
        throw new Error(
          `read_file refuses files larger than ${context.maxFileBytes} bytes`,
        )
      }

      const content = readFileSync(safe.resolved, 'utf8')
      throwIfAborted(ctx.signal)
      const truncated = content.length > context.maxReadChars
      return {
        path: safe.relativePath,
        content: truncated
          ? content.slice(0, context.maxReadChars)
          : content,
        truncated,
      }
    },
  })
}

export function createWriteFileTool(
  options: FileToolOptions = {},
): ToolDefinition {
  const context = createContext(options)
  return defineTool<WriteFileInput, WriteFileOutput>({
    name: WRITE_FILE_TOOL_NAME,
    description: WRITE_FILE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Project-relative path, e.g. docs/notes.md.',
        },
        content: {
          type: 'string',
          description: 'Full replacement content for the file.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      throwIfAborted(ctx.signal)
      if (typeof input.content !== 'string') {
        throw new Error('write_file requires a string "content"')
      }
      const safe = resolveSafeInput(context, input.path)
      const bytes = Buffer.byteLength(input.content, 'utf8')
      if (bytes > context.maxFileBytes) {
        throw new Error(
          `write_file refuses content larger than ${context.maxFileBytes} bytes`,
        )
      }

      const parent = dirname(safe.resolved)
      const existing = safeStatsOrUndefined(safe.resolved)
      let created: boolean
      if (existing === undefined) {
        if (!existsSync(parent)) {
          throw new Error('write_file parent directory does not exist')
        }
        assertRealInside(context, parent, true)
        if (!statSync(parent).isDirectory()) {
          throw new Error('write_file parent path is not a directory')
        }
        created = true
      } else {
        assertNotSymlink(safe.resolved)
        if (!existing.isFile()) {
          throw new Error('write_file path is not a regular file')
        }
        assertRealInside(context, safe.resolved)
        created = false
      }

      throwIfAborted(ctx.signal)
      writeFileSync(safe.resolved, input.content, 'utf8')
      throwIfAborted(ctx.signal)
      return {
        path: safe.relativePath,
        bytes,
        created,
      }
    },
  })
}

export function createFilePlugin(options: FileToolOptions = {}): {
  readonly name: 'file'
  readonly tools: readonly ToolDefinition[]
  register(registry: ToolRegistry): () => void
} {
  const tools = [
    createReadFileTool(options),
    createWriteFileTool(options),
  ]
  return {
    name: 'file',
    tools,
    register(registry) {
      const disposers = tools.map((tool) => registry.register(tool))
      return () => {
        for (const dispose of disposers.reverse()) dispose()
      }
    },
  }
}

function createContext(options: FileToolOptions): FileContext {
  const root = resolve(options.rootDir ?? DEFAULT_FILE_ROOT)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`file plugin root does not exist: ${root}`)
  }
  const limit = positiveInteger(
    options.maxReadCharsLimit ?? DEFAULT_READ_CHARS_LIMIT,
    'maxReadCharsLimit',
  )
  const maxReadChars = Math.min(
    limit,
    positiveInteger(options.maxReadChars ?? DEFAULT_READ_CHARS, 'maxReadChars'),
  )
  return {
    root,
    rootReal: realpathSync(root),
    maxReadChars,
    maxFileBytes: positiveInteger(
      options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
      'maxFileBytes',
    ),
    allowedExtensions: normalizeExtensions(options.allowedExtensions),
  }
}

function normalizeExtensions(
  extensions: readonly string[] | undefined,
): ReadonlySet<string> {
  const source = extensions ?? [...ALLOWED_EXTENSIONS]
  const normalized = new Set<string>()
  for (const extension of source) {
    const value = extension.trim().toLowerCase()
    if (value.length === 0 || value === '.') {
      throw new Error('file option "allowedExtensions" contains an empty value')
    }
    normalized.add(value.startsWith('.') ? value : `.${value}`)
  }
  if (normalized.size === 0) {
    throw new Error('file option "allowedExtensions" must not be empty')
  }
  return normalized
}

function resolveSafeInput(context: FileContext, value: unknown): SafePath {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('file path must be a non-empty string')
  }
  const input = value.trim()
  if (input.includes('\u0000')) throw new Error('file path contains NUL')

  const resolved = resolve(context.root, input)
  const relativePath = relative(context.root, resolved)
  if (
    relativePath.length === 0 ||
    relativePath.startsWith('..') ||
    isAbsolute(relativePath)
  ) {
    throw new Error('file path escapes the project root')
  }

  const normalized = relativePath.split(sep).join('/')
  if (SENSITIVE_PATTERN.test(normalized) || SENSITIVE_PATTERN.test(resolved)) {
    throw new Error('file path is sensitive (.env/key/secret/token/credential)')
  }
  if (!context.allowedExtensions.has(extname(resolved).toLowerCase())) {
    throw new Error('file extension is not allowed')
  }
  return { resolved, relativePath: normalized }
}

function assertRealInside(
  context: FileContext,
  path: string,
  allowRoot = false,
): void {
  const real = realpathSync(path)
  const rel = relative(context.rootReal, real)
  if (
    (rel.length === 0 && !allowRoot) ||
    rel.startsWith('..') ||
    isAbsolute(rel)
  ) {
    throw new Error('file path resolves outside the project root')
  }
}

function assertNotSymlink(path: string): void {
  if (lstatSync(path).isSymbolicLink()) {
    throw new Error('file path must not be a symbolic link')
  }
}

function safeStats(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    throw new Error(
      `read_file cannot access file: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function safeStatsOrUndefined(path: string) {
  const stats = lstatSync(path, { throwIfNoEntry: false })
  return stats
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`file option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
