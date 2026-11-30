/**
 * Aggregate multiple search backends.
 *
 * Backends run sequentially. If one throws, its error is recorded and the other
 * backends still contribute results. Results are de-duplicated by URL and each
 * item carries `source` for provenance. The merged list is capped by the
 * request limit so multiple sources cannot flood the model context.
 */

import { errorMessage } from '../../../utils'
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
}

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
        let results: readonly SearchResult[]
        try {
          results = await backend.search(request, context)
        } catch (error) {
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
          merged.push({ ...result, source: backend.name })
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
