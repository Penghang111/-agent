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
  LlmFinishReason,
  LlmMessage,
  LlmRequest,
  LlmStreamChunk,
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
  /**
   * Convert Markdown image links in user text to OpenAI `image_url` parts.
   * Disabled by default because the official text-only endpoint may reject
   * image content; Harness Bench enables it for the platform's vision model.
   */
  readonly includeImageAttachments?: boolean
  /**
   * Send `stream: false` for every request and project the complete JSON
   * response into chunks. Harness Bench's gateway always returns complete
   * JSON, so SSE parsing would yield an empty assistant message.
   */
  readonly forceNonStreaming?: boolean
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
  const includeImageAttachments = options.includeImageAttachments === true
  const forceNonStreaming = options.forceNonStreaming === true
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

      const body = buildRequestBody(request, model, includeImageAttachments)
      const url = `${baseUrl}/chat/completions`

      // The platform's vision backend rejects streaming image requests with
      // 503, while non-streaming works. Use one non-streaming completion when
      // the history contains image attachments, then project its JSON response
      // back into the normal chunk stream.
      if (
        forceNonStreaming ||
        (includeImageAttachments && messagesHaveImages(request.messages))
      ) {
        yield* streamCompletion(url, apiKey, body, signal)
        return
      }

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

function messagesHaveImages(messages: readonly LlmMessage[]): boolean {
  const pattern = new RegExp(IMAGE_LINK.source, 'i')
  return messages.some(
    (message) =>
      message.role === 'user' && pattern.test(getMessageText(message)),
  )
}

/** Fetch one non-streaming completion (used for vision requests). */
async function* streamCompletion(
  url: string,
  apiKey: string,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
): AsyncGenerator<LlmStreamChunk> {
  const nonStreaming: Record<string, unknown> = { ...body, stream: false }
  delete nonStreaming['stream_options']

  const serialized = JSON.stringify(nonStreaming)
  for (let attempt = 0; ; attempt += 1) {
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: serialized,
        signal,
      })
    } catch (error) {
      throwIfAborted(signal)
      if (attempt < MAX_COMPLETION_RETRIES) {
        await abortableDelay(1000 * (attempt + 1), signal)
        continue
      }
      yield {
        type: 'error',
        error: `DeepSeek request failed: ${errorMessage(error)}`,
      }
      return
    }

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim().slice(0, 500)
      if (RETRYABLE_COMPLETION_STATUSES.has(response.status) && attempt < MAX_COMPLETION_RETRIES) {
        await abortableDelay(1000 * (attempt + 1), signal)
        continue
      }
      yield {
        type: 'error',
        error:
          `DeepSeek API error ${response.status}` +
          (detail.length > 0 ? `: ${detail}` : `: ${response.statusText}`),
      }
      return
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      yield { type: 'error', error: 'DeepSeek returned malformed JSON' }
      return
    }
    throwIfAborted(signal)

    const chunks = parseCompletionResponse(payload)
    const hasOutput = chunks.some(
      (chunk) =>
        chunk.type === 'tool-call' ||
        (chunk.type === 'text-delta' && chunk.delta.trim().length > 0),
    )
    const hadError = chunks.some((chunk) => chunk.type === 'error')
    if (!hasOutput && !hadError && attempt < MAX_EMPTY_COMPLETION_RETRIES) {
      await abortableDelay(EMPTY_COMPLETION_RETRY_DELAY_MS, signal)
      continue
    }
    for (const chunk of chunks) {
      throwIfAborted(signal)
      yield chunk
    }
    return
  }
}

const MAX_COMPLETION_RETRIES = 2
const MAX_EMPTY_COMPLETION_RETRIES = 1
const EMPTY_COMPLETION_RETRY_DELAY_MS = 300
const RETRYABLE_COMPLETION_STATUSES = new Set([429, 500, 502, 503, 504])

function abortableDelay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal?.aborted === true) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Project a non-streaming OpenAI-compatible completion into chunks. */
export function parseCompletionResponse(
  payload: unknown,
): readonly LlmStreamChunk[] {
  if (!isRecord(payload)) {
    return [{ type: 'error', error: 'DeepSeek returned an unexpected response' }]
  }

  if (payload['error'] !== undefined) {
    return [{ type: 'error', error: completionErrorText(payload['error']) }]
  }
  if (typeof payload['code'] === 'string' && payload['code'].length > 0) {
    const message =
      typeof payload['message'] === 'string'
        ? payload['message']
        : 'DeepSeek completion failed'
    return [{ type: 'error', error: message }]
  }

  const choices = payload['choices']
  if (!Array.isArray(choices) || choices.length === 0) {
    return [{ type: 'error', error: 'DeepSeek completion has no choices' }]
  }
  const choice = choices[0]
  if (!isRecord(choice)) {
    return [{ type: 'error', error: 'DeepSeek completion choice is malformed' }]
  }
  const message = isRecord(choice['message']) ? choice['message'] : {}

  const chunks: LlmStreamChunk[] = []
  const contentText = completionContentText(message['content'])
  if (contentText.length > 0) {
    chunks.push({ type: 'text-delta', delta: contentText })
  }

  const calls = message['tool_calls']
  if (Array.isArray(calls)) {
    for (const call of calls) {
      if (!isRecord(call)) continue
      const fn = isRecord(call['function']) ? call['function'] : undefined
      const callId = typeof call['id'] === 'string' ? call['id'] : ''
      const name = fn !== undefined && typeof fn['name'] === 'string' ? fn['name'] : ''
      const rawArguments = fn === undefined ? undefined : fn['arguments']
      const argumentText =
        typeof rawArguments === 'string'
          ? rawArguments
          : rawArguments === undefined
            ? '{}'
            : JSON.stringify(rawArguments)
      if (callId.length === 0 || name.length === 0) continue
      chunks.push({
        type: 'tool-call',
        callId,
        name,
        arguments: argumentText,
      })
    }
  }

  const usage = payload['usage']
  if (isRecord(usage)) {
    chunks.push({
      type: 'usage',
      usage: {
        inputTokens: numberOf(usage['prompt_tokens']),
        outputTokens: numberOf(usage['completion_tokens']),
      },
    })
  }

  chunks.push({
    type: 'done',
    finishReason: mapCompletionFinish(
      choice['finish_reason'],
      chunks.some((chunk) => chunk.type === 'tool-call'),
    ),
  })
  return chunks
}

function completionContentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  const parts: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      parts.push(item)
      continue
    }
    if (!isRecord(item)) continue
    const text = item['text']
    if (typeof text === 'string') parts.push(text)
  }
  return parts.join('')
}

function completionErrorText(value: unknown): string {
  if (typeof value === 'string') return value
  if (isRecord(value) && typeof value['message'] === 'string') {
    return value['message']
  }
  return 'DeepSeek completion failed'
}

function mapCompletionFinish(
  value: unknown,
  hasToolCalls: boolean,
): LlmFinishReason {
  switch (value) {
    case 'stop':
      return 'stop'
    case 'length':
      return 'length'
    case 'tool_calls':
    case 'tool_call':
    case 'tool-call':
      return 'tool-call'
    case 'error':
      return 'error'
    default:
      return hasToolCalls ? 'tool-call' : 'stop'
  }
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildRequestBody(
  request: LlmRequest,
  model: string,
  includeImageAttachments: boolean,
): Record<string, unknown> {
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
    messages: toApiMessages(request.messages, includeImageAttachments),
    stream: true,
    stream_options: { include_usage: true },
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    ...(tools.length === 0 ? {} : { tools, tool_choice: 'auto' }),
  }
}

/** Project harness messages onto the OpenAI-compatible chat format. */
function toApiMessages(
  messages: readonly LlmMessage[],
  includeImageAttachments: boolean,
): unknown[] {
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

    if (message.role === 'user' && includeImageAttachments) {
      projected.push({
        role: 'user',
        content: buildUserContent(text, true),
      })
      continue
    }

    projected.push({ role: message.role, content: text })
  }

  return projected
}

const IMAGE_LINK = /!\[([^\]]*)\]\(((?:https?:\/\/|data:image\/[a-z0-9.+-]+;base64,)[^)\s]+)\)/gi

/**
 * Convert Markdown image links to OpenAI multi-part content.
 *
 * Text keeps an `[附件 N]` placeholder where the image was, followed by one
 * `image_url` part per unique http(s) attachment. When disabled or when there
 * are no image links, the original text string is returned unchanged.
 */
export function buildUserContent(
  text: string,
  includeImages: boolean,
): string | readonly unknown[] {
  if (!includeImages) return text

  const images: string[] = []
  const seen = new Set<string>()
  const cleaned = text.replace(
    new RegExp(IMAGE_LINK.source, 'gi'),
    (_match, label: string, url: string) => {
      if (!seen.has(url)) {
        seen.add(url)
        images.push(url)
      }
      const name = label.trim()
      return `[${name.length > 0 ? name : '附件'}]`
    },
  )

  if (images.length === 0) return text

  const parts: unknown[] = []
  if (cleaned.trim().length > 0) {
    parts.push({ type: 'text', text: cleaned })
  }
  for (const url of images) {
    parts.push({ type: 'image_url', image_url: { url } })
  }
  return parts
}
