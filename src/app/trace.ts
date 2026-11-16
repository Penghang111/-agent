/**
 * Append-only JSONL trace for app runs.
 *
 * Default location: `.dsh/traces/<timestamp>.jsonl`. Trace records intentionally
 * omit prompt text, message bodies and credential-like fields; strings are also
 * redacted defensively. A trace failure never breaks the chat itself.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config'

export interface Trace {
  readonly path: string
  write(event: string, data?: Record<string, unknown>): void
}

export interface CreateTraceOptions {
  readonly rootDir?: string
  readonly now?: Date
}

const SENSITIVE_KEY =
  /(api[-_]?key|authorization|token|secret|password|prompt|messages|message|content|text|arguments)/i
const SECRET_PATTERN = /sk-[A-Za-z0-9_-]+/g
const BEARER_PATTERN = /Bearer\s+\S+/gi

/** Create a trace writer; `config` is used only for non-secret metadata. */
export function createTrace(
  config: Config,
  options: CreateTraceOptions = {},
): Trace {
  const now = options.now ?? new Date()
  const timestamp = now.toISOString().replace(/[:.]/g, '-')
  const rootDir = options.rootDir ?? join(process.cwd(), '.dsh', 'traces')
  const path = join(rootDir, `${timestamp}.jsonl`)

  let writable = true
  try {
    mkdirSync(rootDir, { recursive: true })
  } catch {
    writable = false
    process.stderr.write(`trace disabled: cannot create ${rootDir}\n`)
  }

  let warned = false
  return {
    path,
    write(event, data) {
      if (!writable) return
      const record = {
        ts: new Date().toISOString(),
        mode: config.mode,
        event,
        data: sanitize(data ?? {}, 0),
      }
      try {
        appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8')
      } catch {
        if (!warned) {
          warned = true
          process.stderr.write(`trace write failed: ${path}\n`)
        }
      }
    },
  }
}

function sanitize(value: unknown, depth: number): unknown {
  if (depth > 4) return '[truncated]'
  if (typeof value === 'string') {
    return redact(value).slice(0, 500)
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  ) {
    return value
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitize(item, depth + 1))
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) continue
      result[key] = sanitize(item, depth + 1)
    }
    return result
  }
  return String(value)
}

function redact(value: string): string {
  return value
    .replace(SECRET_PATTERN, '[REDACTED]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
