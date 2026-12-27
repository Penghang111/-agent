/**
 * Harness Bench trace projection.
 *
 * Runner requires a UTF-8 JSONL file with contiguous `seq` values and one
 * complete object per line. This module derives that file from the durable
 * session event log: tool call and tool result events are merged into a single
 * `role: "tool"` record, exactly as the benchmark guide describes.
 */

import { getMessageText, getToolResults } from '../../index'
import type { SessionEvent } from '../../index'

export type BenchTraceRole =
  | 'system'
  | 'user'
  | 'context'
  | 'assistant'
  | 'tool'

export interface BenchTraceRecord {
  readonly seq: number
  readonly turn: number
  readonly time: number
  readonly role: BenchTraceRole
  readonly content?: string
  readonly name?: string
  readonly arguments?: Readonly<Record<string, unknown>>
  readonly result?: string
  readonly end_time?: number
}

export interface BuildBenchTraceOptions {
  /** Temporary credential; every occurrence is replaced before writing. */
  readonly secret?: string
  /**
   * Original prompt. Markdown attachment links are reduced to their label so
   * signed URLs do not enter the trace, per the bench protocol.
   */
  readonly prompt?: string
  /** Defensive per-field cap; keeps the whole JSONL below Runner's 4 MiB. */
  readonly maxFieldChars?: number
}

interface ToolResultInfo {
  readonly content: string
  readonly time: number
}

const DEFAULT_MAX_FIELD_CHARS = 20_000

/** Build the bench trace records from session events. */
export function buildBenchTrace(
  events: readonly SessionEvent[],
  options: BuildBenchTraceOptions = {},
): BenchTraceRecord[] {
  const secret = options.secret
  const maxChars = options.maxFieldChars ?? DEFAULT_MAX_FIELD_CHARS
  const attachments = attachmentRedactions(options.prompt ?? '')
  const results = indexToolResults(events)
  const records: BenchTraceRecord[] = []

  for (const event of events) {
    switch (event.type) {
      case 'system/message':
        records.push({
          seq: 0,
          turn: 0,
          time: event.time,
          role: 'system',
          content: cap(getMessageText(event.data.message), maxChars),
        })
        break
      case 'user/message':
        records.push({
          seq: 0,
          turn: event.data.turn,
          time: event.time,
          role: 'user',
          content: cap(getMessageText(event.data.message), maxChars),
        })
        break
      case 'assistant/message':
        records.push({
          seq: 0,
          turn: event.data.turn,
          time: event.time,
          role: 'assistant',
          content: cap(getMessageText(event.data.message), maxChars),
        })
        break
      case 'tool/call': {
        const result = results.get(event.data.callId)
        records.push({
          seq: 0,
          turn: event.data.turn,
          time: event.time,
          role: 'tool',
          name: event.data.name,
          arguments: redactArguments(
            parseArgumentsObject(event.data.arguments),
            secret,
            attachments,
            maxChars,
          ),
          result: cap(result?.content ?? '', maxChars),
          ...(result === undefined ? {} : { end_time: result.time }),
        })
        break
      }
      default:
        break
    }
  }

  return records.map((record, index) => ({
    ...record,
    seq: index,
    ...(record.content === undefined
      ? {}
      : { content: redactText(record.content, secret, attachments) }),
    ...(record.result === undefined
      ? {}
      : { result: redactText(record.result, secret, attachments) }),
    ...(record.name === undefined
      ? {}
      : { name: redactSecret(record.name, secret) }),
  }))
}

/** Serialize records as one JSON object per line, with no blank lines. */
export function serializeBenchTrace(records: readonly BenchTraceRecord[]): string {
  if (records.length === 0) {
    throw new Error('bench trace must contain at least one record')
  }
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

/** Replace a temporary credential and Bearer headers in free text. */
export function redactSecret(text: string, secret?: string): string {
  let redacted = text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
  if (secret !== undefined && secret.length >= 4) {
    redacted = redacted.split(secret).join('[redacted]')
  }
  return redacted
}

const ATTACHMENT_LINK = /!?\[((?:附件|attachment)\s*\d+[^\]]*)\]\(([^)\s]+)\)/gi

/** Map signed attachment URLs to their labels (`附件 1`). */
export function attachmentRedactions(
  prompt: string,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  const pattern = new RegExp(ATTACHMENT_LINK.source, 'gi')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(prompt)) !== null) {
    const label = match[1]?.trim()
    const url = match[2]
    if (label !== undefined && label.length > 0 && url !== undefined) {
      map.set(url, label)
    }
  }
  return map
}

/** Redact one free-text prompt for the trace (key + attachment signatures). */
export function redactPromptForTrace(
  prompt: string,
  secret?: string,
): string {
  return redactText(prompt, secret, attachmentRedactions(prompt))
}

/** Redact attachment URLs found in `prompt` from arbitrary model text. */
export function redactAttachmentUrls(
  text: string,
  prompt: string,
  secret?: string,
): string {
  return redactText(text, secret, attachmentRedactions(prompt))
}

function redactText(
  text: string,
  secret: string | undefined,
  attachments: ReadonlyMap<string, string>,
): string {
  let redacted = text.replace(
    new RegExp(ATTACHMENT_LINK.source, 'gi'),
    (_match, label: string) => `[${label.trim()}]`,
  )
  for (const [url, label] of attachments) {
    redacted = redacted.split(url).join(label)
  }
  return redactSecret(redacted, secret)
}

function indexToolResults(
  events: readonly SessionEvent[],
): ReadonlyMap<string, ToolResultInfo> {
  const results = new Map<string, ToolResultInfo>()
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    for (const block of getToolResults(event.data.message)) {
      results.set(block.toolCallId, {
        content: block.content,
        time: event.time,
      })
    }
  }
  return results
}

function parseArgumentsObject(raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) return parsed
  } catch {
    // Malformed tool arguments are still recorded as an empty object; the
    // matching tool result already carries the parse error.
  }
  return {}
}

function redactArguments(
  value: Readonly<Record<string, unknown>>,
  secret: string | undefined,
  attachments: ReadonlyMap<string, string>,
  maxChars: number,
): Record<string, unknown> {
  const redacted = redactValue(value, secret, attachments, maxChars)
  return isRecord(redacted) ? redacted : {}
}

function redactValue(
  value: unknown,
  secret: string | undefined,
  attachments: ReadonlyMap<string, string>,
  maxChars: number,
): unknown {
  if (typeof value === 'string') {
    return redactText(cap(value, maxChars), secret, attachments)
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 200)
      .map((item) => redactValue(item, secret, attachments, maxChars))
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      result[redactSecret(key, secret)] = redactValue(
        item,
        secret,
        attachments,
        maxChars,
      )
    }
    return result
  }
  return value
}

function cap(value: string, maxChars: number): string {
  if (maxChars < 1 || value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}…[truncated]`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
