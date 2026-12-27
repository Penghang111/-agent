/**
 * Small dependency-free helpers shared by the runtime.
 *
 * The harness deliberately keeps this layer tiny: identifiers, JSON-safe
 * cloning/freezing, cancellation checks and a promise deferred. Everything
 * else belongs to a feature module.
 */

import { randomUUID } from 'node:crypto'

/** Create a short, globally unique identifier with a readable prefix. */
export function createId(prefix = 'id'): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`
}

/** A JSON object with string keys. */
export type JsonRecord = Record<string, unknown>

/** Return true when a value is a non-null, non-array object. */
export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Clone a JSON-serializable value through its JSON representation.
 *
 * Session events cross this boundary so callers cannot mutate data that has
 * already been appended to the log.
 */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Recursively freeze a JSON-like value. Cycles are not expected in events. */
export function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item)
    return Object.freeze(value) as T
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) deepFreeze(item)
    return Object.freeze(value) as T
  }
  return value
}

/** Truncate text for display without splitting surrogate pairs. */
export function truncate(text: string, maxLength = 120): string {
  if (text.length <= maxLength) return text
  return `${Array.from(text).slice(0, Math.max(0, maxLength - 1)).join('')}…`
}

/** Throw the abort reason when a signal is already aborted. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal === undefined || !signal.aborted) return
  const reason: unknown = signal.reason
  if (reason instanceof Error) throw reason
  throw new Error(reason === undefined ? 'Operation aborted' : String(reason))
}

/** A promise plus its externally held resolve/reject functions. */
export interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
  readonly reject: (reason?: unknown) => void
}

/** Create a deferred whose resolve/reject functions are safe to call later. */
export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Convert an unknown thrown value to a readable string. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Serialize tool output for the model, preserving plain strings verbatim. */
export function serializeToolOutput(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return 'null'
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
