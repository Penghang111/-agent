/**
 * `load_fixture` tool — read a local fixture as UTF-8 text.
 *
 * The fixture root is host configuration; the model supplies only a relative
 * name. Paths are confined to the fixture root so a recipe cannot read outside
 * the configured samples directory.
 */

import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'

export const LOAD_FIXTURE_TOOL_NAME = 'load_fixture'
export const DEFAULT_MAX_FIXTURE_BYTES = 5_000_000

export const LOAD_FIXTURE_DESCRIPTION =
  'Read a local fixture file as UTF-8 text for offline crawler runs. `name` is ' +
  'a path relative to the host-configured fixtures directory (default ' +
  '"fixtures"); absolute paths and ".." escapes are rejected. It never uses ' +
  'the network. Use it before fetch_page to develop and test selectors against ' +
  'recorded samples. Returns { name, path, mediaType, bytes, content }. A size ' +
  'cap is enforced by the host. Binary fixtures are not supported — they are ' +
  'still decoded as UTF-8 text.'

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.md': 'text/markdown; charset=utf-8',
}

export interface LoadFixtureInput {
  readonly name: string
}

export interface LoadFixtureOutput {
  readonly name: string
  /** Absolute path that was read. */
  readonly path: string
  readonly mediaType: string
  readonly bytes: number
  readonly content: string
}

export interface LoadFixtureOptions {
  /** Base for resolving a relative fixtureDir; defaults to process.cwd(). */
  readonly cwd?: string
  /** Fixture root; relative values resolve against `cwd`. Defaults to "fixtures". */
  readonly fixtureDir?: string
  readonly maxFixtureBytes?: number
}

/** Create the `load_fixture` tool. */
export function createLoadFixtureTool(
  options: LoadFixtureOptions = {},
): ToolDefinition {
  const cwd = options.cwd ?? process.cwd()
  const fixtureDir = resolve(cwd, options.fixtureDir ?? 'fixtures')
  const maxFixtureBytes = positiveInteger(
    options.maxFixtureBytes ?? DEFAULT_MAX_FIXTURE_BYTES,
    'maxFixtureBytes',
  )

  return defineTool<LoadFixtureInput, LoadFixtureOutput>({
    name: LOAD_FIXTURE_TOOL_NAME,
    description: LOAD_FIXTURE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Fixture path relative to the configured fixtures directory.',
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const name = requireFixtureName(input.name)
      const absolutePath = resolveFixturePath(fixtureDir, name)

      throwIfAborted(ctx.signal)
      let size: number
      try {
        const info = await stat(absolutePath)
        if (!info.isFile()) {
          throw new Error(`Fixture "${name}" is not a regular file`)
        }
        size = info.size
      } catch (error) {
        if (ctx.signal.aborted) throwIfAborted(ctx.signal)
        if (isNotFound(error)) {
          throw new Error(`Fixture "${name}" not found under "${fixtureDir}"`)
        }
        throw new Error(`load_fixture could not read "${name}": ${errorMessage(error)}`)
      }

      if (size > maxFixtureBytes) {
        throw new Error(
          `Fixture "${name}" is ${size} bytes, above the ${maxFixtureBytes}-byte limit`,
        )
      }

      throwIfAborted(ctx.signal)
      let content: string
      try {
        content = await readFile(absolutePath, 'utf8')
      } catch (error) {
        if (ctx.signal.aborted) throwIfAborted(ctx.signal)
        throw new Error(`load_fixture could not read "${name}": ${errorMessage(error)}`)
      }
      throwIfAborted(ctx.signal)

      return {
        name,
        path: absolutePath,
        mediaType: MEDIA_TYPES[extname(absolutePath).toLowerCase()] ?? 'text/plain',
        bytes: Buffer.byteLength(content, 'utf8'),
        content,
      }
    },
  })
}

function requireFixtureName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name.length === 0) {
    throw new Error('load_fixture requires a non-empty "name" string')
  }
  if (name.includes('\0')) {
    throw new Error('load_fixture "name" must not contain NUL bytes')
  }
  if (isAbsolute(name)) {
    throw new Error('load_fixture "name" must be relative to the fixtures directory')
  }
  return name
}

function resolveFixturePath(fixtureDir: string, name: string): string {
  const target = resolve(fixtureDir, name)
  const offset = relative(fixtureDir, target)
  if (
    offset.length === 0 ||
    offset === '..' ||
    offset.startsWith(`..${sep}`) ||
    isAbsolute(offset)
  ) {
    throw new Error(
      `load_fixture "name" must stay inside the fixtures directory: "${name}"`,
    )
  }
  return target
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`load_fixture option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'ENOENT'
  )
}
