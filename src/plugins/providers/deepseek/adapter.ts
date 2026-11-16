/**
 * DeepSeek provider adapter.
 *
 * This is the only place that performs network I/O for DeepSeek. It implements
 * the provider-neutral `LlmAdapter` contract with Node's global `fetch` and
 * parses OpenAI-compatible SSE into the chunk vocabulary from `core/llm/types.ts`.
 * No vendor SDK is required.
 */

import { getMessageText, getToolCalls, getToolResults } from '../../../core/llm/message'
import type {
  LlmAdapter,
  LlmMessage,
  LlmRequest,
} from '../../../core/llm/types'
import { errorMessage, throwIfAborted } from '../../../utils'
import {
  createDeepSeekSseState,
  flushDeepSeekSse,
  parseDeepSeekSseFragment,
} from './sse'

/** Official endpoint base; `/chat/completions` is appended by the adapter. */
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com'

/** Default model used when neither the option nor the request names one. */
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat'

export interface DeepSeekAdapterOptions {
  /** Defaults to `process.env.DEEPSEEK_API_KEY`. Never logged. */
  readonly apiKey?: string
  /** Defaults to `process.env.DEEPSEEK_MODEL`, then `request.model`. */
  readonly model?: string
  /** Defaults to `process.env.DEEPSEEK_BASE_URL`, then the official URL. */
  readonly baseUrl?: string
}

/**
 * Create a streaming DeepSeek adapter.
 *
 * Throws a clear error when no API key is available, so composition fails at
 * startup instead of crashing later with an undefined key. The key is never
 * included in errors or output.
 */
export function createDeepSeekAdapter(options: DeepSeekAdapterOptions = {}): LlmAdapter {
  const apiKey = (options.apiKey ?? process.env.DEEPSEEK_API_KEY ?? '').trim()
  if (apiKey.length === 0) {
    throw new Error(
      'DeepSeek API key is missing: pass apiKey to createDeepSeekAdapter() or set DEEPSEEK_API_KEY.',
    )
  }

  const configuredModel = (options.model ?? process.env.DEEPSEEK_MODEL ?? '').trim()
  const baseUrl = (
    options.baseUrl ??
    process.env.DEEPSEEK_BASE_URL ??
    DEFAULT_DEEPSEEK_BASE_URL
  )
    .trim()
    .replace(/\/+$/, '')

  if (baseUrl.length === 0) {
    throw new Error('DeepSeek base URL is empty: set baseUrl or DEEPSEEK_BASE_URL.')
  }

  return {
    provider: 'deepseek',
    async *stream(request, signal) {
      throwIfAborted(signal)

      const model =
        configuredModel.length > 0
          ? configuredModel
          : request.model.trim().length > 0
            ? request.model
            : DEFAULT_DEEPSEEK_MODEL

      const body = buildRequestBody(request, model)
      const url = `${baseUrl}/chat/completions`

      let response: Response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        })
      } catch (error) {
        throwIfAborted(signal)
        yield { type: 'error', error: `DeepSeek request failed: ${errorMessage(error)}` }
        return
      }

      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).trim().slice(0, 500)
        yield {
          type: 'error',
          error:
            `DeepSeek API error ${response.status}` +
            (detail.length > 0 ? `: ${detail}` : `: ${response.statusText}`),
        }
        return
      }

      if (response.body === null) {
        yield { type: 'error', error: 'DeepSeek response has no body' }
        return
      }

      const decoder = new TextDecoder()
      let state = createDeepSeekSseState()
      const reader = response.body.getReader()

      try {
        while (!state.completed) {
          throwIfAborted(signal)
          const { done, value } = await reader.read()
          if (done) break
          throwIfAborted(signal)

          const parsed = parseDeepSeekSseFragment(
            decoder.decode(value, { stream: true }),
            state,
          )
          state = parsed.state
          for (const chunk of parsed.chunks) {
            throwIfAborted(signal)
            yield chunk
          }
        }

        if (!state.completed) {
          const tail = parseDeepSeekSseFragment(decoder.decode(), state)
          state = tail.state
          for (const chunk of tail.chunks) {
            throwIfAborted(signal)
            yield chunk
          }
        }

        if (!state.completed) {
          const flushed = flushDeepSeekSse(state)
          state = flushed.state
          for (const chunk of flushed.chunks) {
            throwIfAborted(signal)
            yield chunk
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }
    },
  }
}

function buildRequestBody(request: LlmRequest, model: string): Record<string, unknown> {
  const tools =
    request.tools === undefined
      ? []
      : request.tools.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        }))

  return {
    model,
    messages: toApiMessages(request.messages),
    stream: true,
    stream_options: { include_usage: true },
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    ...(tools.length === 0 ? {} : { tools, tool_choice: 'auto' }),
  }
}

/** Project harness messages onto the OpenAI-compatible chat format. */
function toApiMessages(messages: readonly LlmMessage[]): unknown[] {
  const projected: unknown[] = []

  for (const message of messages) {
    if (message.role === 'tool') {
      for (const block of getToolResults(message)) {
        projected.push({
          role: 'tool',
          tool_call_id: block.toolCallId,
          content: block.content,
        })
      }
      continue
    }

    const text = getMessageText(message)

    if (message.role === 'assistant') {
      const calls = getToolCalls(message)
      if (calls.length > 0) {
        projected.push({
          role: 'assistant',
          content: text,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments },
          })),
        })
        continue
      }
    }

    projected.push({ role: message.role, content: text })
  }

  return projected
}
