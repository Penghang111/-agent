/**
 * LLM runtime facade. Composes adapters and exposes the `ctx.lln` interface.
 */

import { createAdapterRegistry } from './adapter'
import { assembleAssistantMessage } from './message'
import type {
  LlmAdapter,
  LlmContext,
  LlmRequest,
  LlmResponse,
  LlmRuntime,
  LlmStreamChunk,
} from './types'

export * from './types'
export * from './message'
export * from './adapter'

/** Consume a stream and assemble its terminal response. */
export async function collectLlmStream(
  stream: AsyncIterable<LlmStreamChunk>,
  options: { readonly id?: string } = {},
): Promise<LlmResponse> {
  const chunks: LlmStreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  const assembled = assembleAssistantMessage(chunks, options)
  return {
    message: assembled.message,
    ...(assembled.usage === undefined ? {} : { usage: assembled.usage }),
    finishReason: assembled.finishReason,
  }
}

/**
 * Create the provider registry used by every agent.
 *
 * Requests are routed by provider name. Missing providers yield an error chunk
 * rather than silently falling back to another vendor.
 */
export function createLlmRuntime(adapters: readonly LlmAdapter[] = []): LlmRuntime {
  const registry = createAdapterRegistry(adapters)
  const adapterMap: ReadonlyMap<string, LlmAdapter> = new Map(
    registry.list().map((adapter) => [adapter.provider, adapter]),
  )

  const runtime: LlmRuntime = {
    adapters: adapterMap,
    resolve(provider) {
      return registry.get(provider)
    },
    stream(provider, request, signal) {
      const adapter = registry.get(provider)
      if (adapter !== undefined) return adapter.stream(request, signal)
      return (async function* missingProvider(): AsyncIterable<LlmStreamChunk> {
        yield {
          type: 'error',
          error: `No LLM adapter registered for provider "${provider}"`,
        }
        yield { type: 'done', finishReason: 'error' }
      })()
    },
    async complete(provider, request, signal) {
      return collectLlmStream(runtime.stream(provider, request, signal))
    },
  }
  return runtime
}

/** Wrap a runtime into the context object passed through runtime services. */
export function createLlmContext(runtime: LlmRuntime): LlmContext {
  return { lln: runtime, llm: runtime }
}

/** Module composition helper kept for symmetry with other core modules. */
export function createLlmModule(adapters: readonly LlmAdapter[] = []) {
  const runtime = createLlmRuntime(adapters)
  return { runtime, context: createLlmContext(runtime) }
}

/** Re-export request/response types commonly needed by adapter authors. */
export type { LlmRequest, LlmResponse }
