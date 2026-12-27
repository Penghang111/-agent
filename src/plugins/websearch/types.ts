/**
 * Websearch plugin contracts.
 *
 * Backends are host configuration, not model-selectable tool arguments.
 */

export interface SearchRequest {
  readonly query: string
  readonly limit: number
}

export interface SearchResult {
  readonly title: string
  readonly url: string
  readonly snippet: string
  /** Set by the aggregate backend for per-result provenance. */
  readonly source?: string
}

/** Context passed to every backend; network I/O must forward `signal`. */
export interface SearchContext {
  readonly signal: AbortSignal
}

export interface SearchBackend {
  readonly name: string
  search(
    request: SearchRequest,
    context: SearchContext,
  ): Promise<readonly SearchResult[]>
}
