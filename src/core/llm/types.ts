/**
 * Provider-neutral LLM contracts.
 *
 * The agent loop only knows how to request a stream of chunks and how to
 * re-assemble them. Vendor request/response details stay behind `LlmAdapter`.
 */

/** Roles the harness can put into model-visible history. */
export type LlmRole = 'system' | 'user' | 'assistant' | 'tool'

/** A plain text content block. */
export interface LlmTextBlock {
  readonly type: 'text'
  readonly text: string
}

/** A tool invocation requested by the assistant. */
export interface LlmToolCallBlock {
  readonly type: 'tool-call'
  readonly id: string
  readonly name: string
  /** Raw JSON arguments as emitted by the model. Parsed by the tool executor. */
  readonly arguments: string
}

/** The result of one tool call, projected back to the model. */
export interface LlmToolResultBlock {
  readonly type: 'tool-result'
  readonly toolCallId: string
  readonly name: string
  readonly content: string
  readonly isError?: boolean
}

/** The subset of content blocks this educational harness supports. */
export type LlmContentBlock = LlmTextBlock | LlmToolCallBlock | LlmToolResultBlock

/** One model-visible message. Messages are immutable values. */
export interface LlmMessage {
  readonly id: string
  readonly role: LlmRole
  readonly content: readonly LlmContentBlock[]
  readonly createdAt?: number
}

/** A tool declaration sent with a model request. */
export interface LlmToolSchema {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
}

/** A single model request. */
export interface LlmRequest {
  readonly model: string
  readonly messages: readonly LlmMessage[]
  readonly tools?: readonly LlmToolSchema[]
  readonly temperature?: number
  readonly maxTokens?: number
  readonly sessionId?: string
}

/** Token accounting returned by an adapter when available. */
export interface LlmUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

/** Why a model stream finished. */
export type LlmFinishReason = 'stop' | 'tool-call' | 'length' | 'error'

/** Streamed text fragment. */
export interface LlmTextDeltaChunk {
  readonly type: 'text-delta'
  readonly delta: string
}

/** A complete tool call emitted by the stream. */
export interface LlmToolCallChunk {
  readonly type: 'tool-call'
  readonly callId: string
  readonly name: string
  readonly arguments: string
}

/** Optional usage update. */
export interface LlmUsageChunk {
  readonly type: 'usage'
  readonly usage: LlmUsage
}

/** Terminal successful chunk. */
export interface LlmDoneChunk {
  readonly type: 'done'
  readonly finishReason: LlmFinishReason
}

/** Terminal failure chunk. */
export interface LlmErrorChunk {
  readonly type: 'error'
  readonly error: string
}

/** The complete streaming vocabulary of an adapter. */
export type LlmStreamChunk =
  | LlmTextDeltaChunk
  | LlmToolCallChunk
  | LlmUsageChunk
  | LlmDoneChunk
  | LlmErrorChunk

/** An assembled response returned by `complete()`. */
export interface LlmResponse {
  readonly message: LlmMessage
  readonly usage?: LlmUsage
  readonly finishReason: LlmFinishReason
}

/** Contract every model provider implements. */
export interface LlmAdapter {
  readonly provider: string
  stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamChunk>
}

/** Provider registry plus a convenience non-streaming entry point. */
export interface LlmRuntime {
  readonly adapters: ReadonlyMap<string, LlmAdapter>
  resolve(provider: string): LlmAdapter | undefined
  stream(provider: string, request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamChunk>
  complete(provider: string, request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>
}

/**
 * Context facade used by higher layers.
 *
 * `lln` is kept for compatibility with the skeleton's documented name; `llm`
 * is an alias matching the official harness wording.
 */
export interface LlmContext {
  readonly lln: LlmRuntime
  readonly llm: LlmRuntime
}

/** Narrow an unknown value to an adapter. */
export function isLlmAdapter(value: unknown): value is LlmAdapter {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<LlmAdapter>
  return typeof candidate.provider === 'string' && typeof candidate.stream === 'function'
}
