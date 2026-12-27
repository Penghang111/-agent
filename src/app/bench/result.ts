/**
 * Harness Bench result and output collection.
 *
 * The final stdout block is fixed by the protocol:
 *
 *   <hb_result>
 *   {"answer":"...","outputs":[{"path":"...","content":"..."}],"trace":"/abs/..."}
 *   </hb_result>
 *
 * Only files produced by successful `write_file` / `save_csv` calls are
 * reported. Each output carries a short, non-empty description, never the
 * whole file body.
 */

import { statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { getToolResults } from '../../index'
import type { SessionEvent } from '../../index'

export interface BenchOutput {
  readonly path: string
  readonly content: string
}

export interface BenchResult {
  readonly answer: string
  readonly outputs: readonly BenchOutput[]
  readonly trace: string
}

export const BENCH_RESULT_OPEN = '<hb_result>'
export const BENCH_RESULT_CLOSE = '</hb_result>'

interface ToolCallInfo {
  readonly name: string
  readonly arguments: Readonly<Record<string, unknown>>
}

/** Collect successful file-producing tool calls in event order. */
export function collectBenchOutputs(
  events: readonly SessionEvent[],
  cwd: string,
): BenchOutput[] {
  const calls = new Map<string, ToolCallInfo>()
  const outputs = new Map<string, BenchOutput>()

  for (const event of events) {
    if (event.type === 'tool/call') {
      calls.set(event.data.callId, {
        name: event.data.name,
        arguments: parseArgumentsObject(event.data.arguments),
      })
      continue
    }
    if (event.type !== 'tool/result') continue

    for (const block of getToolResults(event.data.message)) {
      if (block.isError === true) continue
      const call = calls.get(block.toolCallId)
      if (call === undefined) continue
      const output = outputForCall(call, block.content, cwd)
      if (output === undefined) continue
      const absolute = resolve(cwd, output.path)
      outputs.set(absolute, output)
    }
  }

  return [...outputs.values()]
}

/** Format the single result block Runner parses from stdout. */
export function formatBenchResult(result: BenchResult): string {
  const payload: BenchResult = {
    answer: result.answer,
    outputs: result.outputs.map((output) => ({
      path: output.path,
      content: output.content,
    })),
    trace: result.trace,
  }
  return `${BENCH_RESULT_OPEN}\n${JSON.stringify(payload, null, 2)}\n${BENCH_RESULT_CLOSE}\n`
}

function outputForCall(
  call: ToolCallInfo,
  rawResult: string,
  cwd: string,
): BenchOutput | undefined {
  const result = parseResultObject(rawResult)
  if (call.name === 'write_file') {
    const rawPath =
      stringField(result, 'path') ?? stringField(call.arguments, 'path')
    if (rawPath === undefined) return undefined
    const absolute = resolve(cwd, rawPath)
    const stats = regularFile(absolute)
    if (stats === undefined) return undefined
    const bytes = numberField(result, 'bytes') ?? stats.size
    return {
      path: displayPath(absolute, cwd),
      content: `write_file 写入的文本文件，共 ${bytes} 字节`,
    }
  }

  if (call.name === 'save_csv') {
    const rawPath =
      stringField(result, 'path') ?? stringField(call.arguments, 'path')
    if (rawPath === undefined) return undefined
    const absolute = resolve(cwd, rawPath)
    const stats = regularFile(absolute)
    if (stats === undefined) return undefined
    const rows = numberField(result, 'rows')
    const columns = result['columns']
    const bytes = numberField(result, 'bytes') ?? stats.size
    const shape =
      rows === undefined
        ? ''
        : Array.isArray(columns)
          ? `，${rows} 行 × ${columns.length} 列`
          : `，${rows} 行`
    return {
      path: displayPath(absolute, cwd),
      content: `CSV 数据文件${shape}，共 ${bytes} 字节`,
    }
  }

  return undefined
}

function displayPath(absolute: string, cwd: string): string {
  const rel = relative(cwd, absolute)
  if (rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)) {
    return rel.split(sep).join('/')
  }
  return absolute
}

function regularFile(path: string): { readonly size: number } | undefined {
  try {
    const stats = statSync(path)
    return stats.isFile() ? { size: stats.size } : undefined
  } catch {
    return undefined
  }
}

function parseArgumentsObject(raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) return parsed
  } catch {
    // The tool result already reports malformed arguments.
  }
  return {}
}

function parseResultObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) return parsed
  } catch {
    // Non-JSON tool output is not a file-producing result.
  }
  return {}
}

function stringField(
  value: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const field = value[key]
  return typeof field === 'string' && field.trim().length > 0
    ? field.trim()
    : undefined
}

function numberField(
  value: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const field = value[key]
  return typeof field === 'number' && Number.isFinite(field) && field >= 0
    ? field
    : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
