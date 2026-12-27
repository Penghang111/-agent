/**
 * Adapter registry and offline adapters for examples/tests.
 *
 * No vendor SDK is imported here. Real providers can be registered from a
 * separate package by implementing `LlmAdapter`.
 */

import { throwIfAborted } from '../../utils'
import { getMessageText } from './message'
import type {
  LlmAdapter,
  LlmFinishReason,
  LlmRequest,
  LlmStreamChunk,
  LlmUsage,
} from './types'
import { isLlmAdapter } from './types'

/** Mutable registry used while composing the runtime. */
export interface AdapterRegistry {
  register(adapter: LlmAdapter): () => void
  get(provider: string): LlmAdapter | undefined
  list(): LlmAdapter[]
  has(provider: string): boolean
}

/** One deterministic turn produced by the scripted adapter. */
export interface ScriptedTurn {
  readonly text?: string
  readonly toolCalls?: readonly {
    readonly id: string
    readonly name: string
    readonly arguments: string
  }[]
  readonly finishReason?: LlmFinishReason
  readonly usage?: LlmUsage
}

/** Produce a turn from the request and the zero-based call index. */
export type ScriptedTurnFactory = (request: LlmRequest, index: number) => ScriptedTurn

/** An async chunk generator used by {@link createFunctionLlmAdapter}. */
export type LlmChunkHandler = (
  request: LlmRequest,
  signal?: AbortSignal,
) => AsyncIterable<LlmStreamChunk>

/** Create an isolated adapter registry. Duplicate providers are rejected. */
export function createAdapterRegistry(adapters: readonly LlmAdapter[] = []): AdapterRegistry {
  const byProvider = new Map<string, LlmAdapter>()

  const register = (adapter: LlmAdapter): (() => void) => {
    if (!isLlmAdapter(adapter)) throw new TypeError('LlmAdapter requires provider and stream()')
    if (byProvider.has(adapter.provider)) {
      throw new Error(`LLM adapter already registered for provider "${adapter.provider}"`)
    }
    byProvider.set(adapter.provider, adapter)
    return () => {
      if (byProvider.get(adapter.provider) === adapter) byProvider.delete(adapter.provider)
    }
  }

  for (const adapter of adapters) register(adapter)

  return {
    register,
    get: (provider) => byProvider.get(provider),
    list: () => [...byProvider.values()],
    has: (provider) => byProvider.has(provider),
  }
}

/** Build a trivial streaming adapter from a chunk handler. */
export function createFunctionLlmAdapter(provider: string, handler: LlmChunkHandler): LlmAdapter {
  return {
    provider,
    stream(request, signal) {
      return handler(request, signal)
    },
  }
}

/**
 * Deterministic offline adapter.
 *
 * Each request consumes one scripted turn. Exhausting the script produces a
 * readable fallback instead of hanging, which keeps examples forgiving.
 */
export function createScriptedLlmAdapter(
  provider: string,
  script: readonly ScriptedTurn[] | ScriptedTurnFactory,
): LlmAdapter {
  let cursor = 0
  return {
    provider,
    async *stream(request, signal) {
      const index = cursor++
      const turn =
        typeof script === 'function'
          ? script(request, index)
          : (script[index] ?? {
              text: `[scripted:${provider}] no scripted turn for request #${index + 1}`,
              finishReason: 'stop',
            })

      throwIfAborted(signal)
      if (turn.text !== undefined && turn.text.length > 0) {
        yield { type: 'text-delta', delta: turn.text }
      }
      for (const call of turn.toolCalls ?? []) {
        throwIfAborted(signal)
        yield {
          type: 'tool-call',
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
        }
      }
      if (turn.usage !== undefined) yield { type: 'usage', usage: turn.usage }
      yield {
        type: 'done',
        finishReason:
          turn.finishReason ?? ((turn.toolCalls?.length ?? 0) > 0 ? 'tool-call' : 'stop'),
      }
    },
  }
}

/** Echo the latest user text; useful for smoke tests and CLI experiments. */
export function createEchoLlmAdapter(provider = 'echo'): LlmAdapter {
  return createFunctionLlmAdapter(provider, async function* (request, signal) {
    throwIfAborted(signal)
    const latestUser = [...request.messages].reverse().find((message) => message.role === 'user')
    const text = latestUser === undefined ? '(no user message)' : getMessageText(latestUser)
    yield { type: 'text-delta', delta: `[${provider}] ${text}` }
    yield {
      type: 'done',
      finishReason: 'stop',
    }
  })
}

/** Adapter used when a provider name has not been configured. */
export function createUnconfiguredAdapter(provider: string): LlmAdapter {
  return createFunctionLlmAdapter(provider, async function* () {
    yield {
      type: 'error',
      error: `No LLM adapter registered for provider "${provider}"`,
    }
    yield { type: 'done', finishReason: 'error' }
  })
}
