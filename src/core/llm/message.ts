/**
 * Message construction and stream assembly.
 *
 * A model stream is intentionally normalized into one immutable assistant
 * message containing text and tool-call blocks. The session stores that message
 * once, so retries/replays do not need vendor-specific chunk formats.
 */

import { createId } from '../../utils'
import type {
  LlmContentBlock,
  LlmFinishReason,
  LlmMessage,
  LlmRole,
  LlmStreamChunk,
  LlmTextBlock,
  LlmToolCallBlock,
  LlmToolResultBlock,
  LlmUsage,
} from './types'

/** Options accepted by {@link createLlmMessage}. */
export interface CreateMessageOptions {
  readonly id?: string
  readonly createdAt?: number
}

/** Input for {@link createToolResultMessage}. */
export interface ToolResultMessageInput {
  readonly toolCallId: string
  readonly name: string
  readonly content: string
  readonly isError?: boolean
  readonly id?: string
}

/** Result of replaying a chunk stream into a durable assistant message. */
export interface AssistantBuildResult {
  readonly message: LlmMessage
  readonly usage?: LlmUsage
  readonly finishReason: LlmFinishReason
  readonly text: string
}

/** Create a text content block. */
export function textBlock(text: string): LlmTextBlock {
  return { type: 'text', text }
}

/** Create a tool-result content block. */
export function toolResultBlock(input: ToolResultMessageInput): LlmToolResultBlock {
  return {
    type: 'tool-result',
    toolCallId: input.toolCallId,
    name: input.name,
    content: input.content,
    ...(input.isError === true ? { isError: true } : {}),
  }
}

/** Create an immutable model-visible message. */
export function createLlmMessage(
  role: LlmRole,
  content: string | readonly LlmContentBlock[],
  options: CreateMessageOptions = {},
): LlmMessage {
  return Object.freeze({
    id: options.id ?? createId('msg'),
    role,
    content: Object.freeze(
      typeof content === 'string'
        ? [Object.freeze(textBlock(content))]
        : content.map((block) => Object.freeze({ ...block })),
    ),
    createdAt: options.createdAt ?? Date.now(),
  })
}

/** Create a simple text message. */
export function createTextMessage(role: LlmRole, text: string): LlmMessage {
  return createLlmMessage(role, text)
}

/** Create the model-facing result of a tool execution. */
export function createToolResultMessage(input: ToolResultMessageInput): LlmMessage {
  return createLlmMessage('tool', [toolResultBlock(input)], { id: input.id })
}

/** Concatenate every text block in a message. */
export function getMessageText(message: LlmMessage): string {
  return message.content
    .filter((block): block is LlmTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

/** Extract all tool calls from a message. */
export function getToolCalls(message: LlmMessage): LlmToolCallBlock[] {
  return message.content.filter((block): block is LlmToolCallBlock => block.type === 'tool-call')
}

/** Extract all tool results from a message. */
export function getToolResults(message: LlmMessage): LlmToolResultBlock[] {
  return message.content.filter((block): block is LlmToolResultBlock => block.type === 'tool-result')
}

/**
 * Replay stream chunks into one assistant message.
 *
 * Error chunks become exceptions. A stream that ends without an explicit
 * `done` chunk is synthesized as `stop` (or `tool-call` when calls were seen).
 */
export function assembleAssistantMessage(
  chunks: readonly LlmStreamChunk[],
  options: { readonly id?: string } = {},
): AssistantBuildResult {
  let text = ''
  let usage: LlmUsage | undefined
  let finishReason: LlmFinishReason | undefined
  const calls: LlmToolCallBlock[] = []

  for (const chunk of chunks) {
    switch (chunk.type) {
      case 'text-delta':
        text += chunk.delta
        break
      case 'tool-call':
        calls.push(
          Object.freeze({
            type: 'tool-call',
            id: chunk.callId,
            name: chunk.name,
            arguments: chunk.arguments,
          }),
        )
        break
      case 'usage':
        usage = chunk.usage
        break
      case 'done':
        finishReason = chunk.finishReason
        break
      case 'error':
        throw new Error(chunk.error)
    }
  }

  if (finishReason === 'error') {
    throw new Error('Model stream finished with an error')
  }

  const content: LlmContentBlock[] = []
  if (text.length > 0) content.push(textBlock(text))
  content.push(...calls)

  const resolvedFinish = finishReason ?? (calls.length > 0 ? 'tool-call' : 'stop')
  return {
    message: createLlmMessage('assistant', content, { id: options.id }),
    usage,
    finishReason: resolvedFinish,
    text,
  }
}

/** Concatenate the text content of several messages (used for diagnostics). */
export function joinMessageText(messages: readonly LlmMessage[], separator = '\n'): string {
  return messages.map(getMessageText).filter(Boolean).join(separator)
}
