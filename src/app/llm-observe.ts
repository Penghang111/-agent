/**
 * App-layer adapter observer.
 *
 * Forwards every chunk to the Agent Loop unchanged, while exposing text deltas
 * to a terminal UI. This keeps streaming observable without changing core.
 */

import type { LlmAdapter } from '../index'

/** Wrap an adapter and report each text delta to `onDelta`. */
export function createObservingLlmAdapter(
  inner: LlmAdapter,
  onDelta: (text: string) => void,
): LlmAdapter {
  return {
    provider: inner.provider,
    async *stream(request, signal) {
      for await (const chunk of inner.stream(request, signal)) {
        if (chunk.type === 'text-delta') onDelta(chunk.delta)
        yield chunk
      }
    },
  }
}
