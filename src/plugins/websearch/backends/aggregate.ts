/**
 * Aggregate multiple search backends.
 *
 * Backends run sequentially. If one throws, its error is recorded and the other
 * backends still contribute results. Results are de-duplicated by URL and each
 * item carries `source` for provenance. The merged list is capped by the
 * request limit so multiple sources cannot flood the model context.
 */

import { errorMessage, throwIfAborted } from '../../../utils'
import type {
  SearchBackend,
  SearchContext,
  SearchRequest,
  SearchResult,
} from '../types'

export interface AggregateBackendError {
  readonly backend: string
  readonly message: string
}

export interface AggregateBackend extends SearchBackend {
  readonly backends: readonly SearchBackend[]
  /** Errors from the most recent search call. */
  lastErrors(): readonly AggregateBackendError[]
}

export interface AggregateBackendOptions {
  readonly name?: string
  /** Per-backend timeout; default 9000ms. */
  readonly backendTimeoutMs?: number
}

export const DEFAULT_BACKEND_TIMEOUT_MS = 9000

/** Create an ordered, fault-tolerant aggregate of search backends. */
export function createAggregateBackend(
  backends: readonly SearchBackend[],
  options: AggregateBackendOptions = {},
): AggregateBackend {
  if (backends.length === 0) {
    throw new Error('createAggregateBackend requires at least one backend')
  }

  const name =
    options.name ?? backends.map((backend) => backend.name).join('+')
  const backendTimeoutMs = positiveInteger(
    options.backendTimeoutMs ?? DEFAULT_BACKEND_TIMEOUT_MS,
    'backendTimeoutMs',
  )
  let errors: AggregateBackendError[] = []

  return {
    name,
    backends,
    lastErrors() {
      return [...errors]
    },
    async search(request: SearchRequest, context: SearchContext) {
      errors = []
      const merged: SearchResult[] = []
      const seen = new Set<string>()

      for (const backend of backends) {
        if (merged.length >= request.limit) break
        let results: readonly SearchResult[]
        try {
          results = await searchWithTimeout(
            backend,
            request,
            context,
            backendTimeoutMs,
          )
        } catch (error) {
          throwIfAborted(context.signal)
          errors.push({
            backend: backend.name,
            message: errorMessage(error),
          })
          continue
        }

        for (const result of results.slice(0, request.limit)) {
          if (merged.length >= request.limit) break
          const key = normalizeUrlKey(result.url)
          if (seen.has(key)) continue
          seen.add(key)
          merged.push({ ...result, source: result.source ?? backend.name })
        }
      }

      return merged
    },
  }
}

function normalizeUrlKey(value: string): string {
  try {
    const url = new URL(value)
    url.hash = ''
    return url.href.replace(/\/$/, '')
  } catch {
    return value.trim()
  }
}

function searchWithTimeout(
  backend: SearchBackend,
  request: SearchRequest,
  context: SearchContext,
  timeoutMs: number,
): Promise<readonly SearchResult[]> {
  return new Promise((resolve, reject) => {
    if (context.signal.aborted) {
      reject(abortReason(context.signal))
      return
    }

    const controller = new AbortController()
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      context.signal.removeEventListener('abort', onAbort)
    }
    const resolveOnce = (value: readonly SearchResult[]): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const rejectOnce = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onAbort = (): void => {
      const reason = abortReason(context.signal)
      controller.abort(reason)
      rejectOnce(reason)
    }

    timer = setTimeout(() => {
      const error = new Error(
        `search backend "${backend.name}" timed out after ${timeoutMs}ms`,
      )
      controller.abort(error)
      rejectOnce(error)
    }, timeoutMs)
    context.signal.addEventListener('abort', onAbort, { once: true })

    void backend
      .search(request, { ...context, signal: controller.signal })
      .then(resolveOnce, rejectOnce)
  })
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('The operation was aborted')
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`aggregate option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
