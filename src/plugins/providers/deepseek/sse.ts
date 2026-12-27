/**
 * Pure SSE parsing for DeepSeek's OpenAI-compatible streaming API.
 *
 * The parser is independent of network I/O: feed it text fragments and carry
 * the returned state forward, or feed a complete recorded sample to
 * {@link parseDeepSeekSseText}. It only emits the chunk types defined in
 * `core/llm/types.ts`.
 */

import type {
  LlmFinishReason,
  LlmStreamChunk,
  LlmUsage,
} from '../../../core/llm/types'

/** Accumulated tool call; arguments arrive as JSON fragments. */
export interface DeepSeekToolCallDelta {
  readonly index: number
  readonly id: string
  readonly name: string
  readonly arguments: string
}

/** Immutable parser state carried between fragments. */
export interface DeepSeekSseState {
  /** Incomplete line left over from the previous fragment. */
  readonly buffer: string
  /** `data:` lines collected for the event currently being parsed. */
  readonly dataLines: readonly string[]
  readonly toolCalls: readonly DeepSeekToolCallDelta[]
  readonly finishReason?: LlmFinishReason
  readonly usage?: LlmUsage
  /** True once `[DONE]` or an end-of-stream flush emitted the terminal chunk. */
  readonly completed: boolean
}

export interface DeepSeekSseParseResult {
  readonly chunks: readonly LlmStreamChunk[]
  readonly state: DeepSeekSseState
}

interface MutableSseState {
  buffer: string
  dataLines: string[]
  toolCalls: {
    index: number
    id: string
    name: string
    arguments: string
  }[]
  finishReason: LlmFinishReason | undefined
  usage: LlmUsage | undefined
  completed: boolean
}

/** Empty parser state for a fresh stream. */
export function createDeepSeekSseState(): DeepSeekSseState {
  return {
    buffer: '',
    dataLines: [],
    toolCalls: [],
    completed: false,
  }
}

/**
 * Parse one arbitrary text fragment.
 *
 * The function does not mutate `state`; callers must pass the returned state
 * into the next fragment. Incomplete lines stay in `state.buffer`.
 */
export function parseDeepSeekSseFragment(
  fragment: string,
  state: DeepSeekSseState,
): DeepSeekSseParseResult {
  if (state.completed) return { chunks: [], state }

  const chunks: LlmStreamChunk[] = []
  const work = toMutable(state)
  work.buffer += fragment

  let newline = work.buffer.indexOf('\n')
  while (newline >= 0) {
    const line = stripCarriageReturn(work.buffer.slice(0, newline))
    work.buffer = work.buffer.slice(newline + 1)
    handleLine(line, work, chunks)
    if (work.completed) return { chunks, state: toImmutable(work) }
    newline = work.buffer.indexOf('\n')
  }

  return { chunks, state: toImmutable(work) }
}

/**
 * Flush a parser that reached end of stream.
 *
 * Handles a trailing line without `\n`, dispatches a pending event, and emits
 * complete tool calls plus the terminal `done` chunk if `[DONE]` was absent.
 */
export function flushDeepSeekSse(state: DeepSeekSseState): DeepSeekSseParseResult {
  if (state.completed) return { chunks: [], state }

  const chunks: LlmStreamChunk[] = []
  const work = toMutable(state)

  if (work.buffer.length > 0) {
    handleLine(stripCarriageReturn(work.buffer), work, chunks)
    work.buffer = ''
  }

  dispatchEvent(work, chunks)

  if (!work.completed) {
    emitToolCalls(work, chunks)
    chunks.push({
      type: 'done',
      finishReason:
        work.finishReason ?? (work.toolCalls.length > 0 ? 'tool-call' : 'stop'),
    })
    work.completed = true
  }

  return { chunks, state: toImmutable(work) }
}

/**
 * Parse a complete SSE sample (multiple events, optionally ending in
 * `[DONE]`) into the chunk sequence an adapter would yield.
 */
export function parseDeepSeekSseText(text: string): readonly LlmStreamChunk[] {
  const parsed = parseDeepSeekSseFragment(text, createDeepSeekSseState())
  const flushed = flushDeepSeekSse(parsed.state)
  return [...parsed.chunks, ...flushed.chunks]
}

function handleLine(line: string, work: MutableSseState, chunks: LlmStreamChunk[]): void {
  if (line.length === 0) {
    dispatchEvent(work, chunks)
    return
  }
  if (line.startsWith(':')) return
  if (line.startsWith('data:')) {
    const value = line.slice('data:'.length)
    work.dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
  }
  // `event:`, `id:`, `retry:` and unknown fields are not needed for chat chunks.
}

function dispatchEvent(work: MutableSseState, chunks: LlmStreamChunk[]): void {
  if (work.dataLines.length === 0) return

  const data = work.dataLines.join('\n')
  work.dataLines = []

  if (data === '[DONE]') {
    emitToolCalls(work, chunks)
    chunks.push({
      type: 'done',
      finishReason:
        work.finishReason ?? (work.toolCalls.length > 0 ? 'tool-call' : 'stop'),
    })
    work.completed = true
    return
  }

  let payload: unknown
  try {
    payload = JSON.parse(data)
  } catch {
    chunks.push({ type: 'error', error: 'Malformed SSE data: expected JSON' })
    return
  }

  if (!isRecord(payload)) return

  const error = payload.error
  if (error !== undefined) {
    const message =
      isRecord(error) && typeof error.message === 'string'
        ? error.message
        : typeof error === 'string'
          ? error
          : 'DeepSeek stream returned an error'
    chunks.push({ type: 'error', error: message })
    return
  }

  applyUsage(payload.usage, work, chunks)
  applyChoice(payload.choices, work, chunks)
}

function applyUsage(
  usage: unknown,
  work: MutableSseState,
  chunks: LlmStreamChunk[],
): void {
  if (!isRecord(usage)) return
  work.usage = {
    inputTokens: numberOf(usage.prompt_tokens),
    outputTokens: numberOf(usage.completion_tokens),
  }
  chunks.push({ type: 'usage', usage: work.usage })
}

function applyChoice(
  choices: unknown,
  work: MutableSseState,
  chunks: LlmStreamChunk[],
): void {
  if (!Array.isArray(choices) || choices.length === 0) return
  const choice = choices[0]
  if (!isRecord(choice)) return

  const delta = choice.delta
  if (isRecord(delta)) {
    const content = delta.content
    if (typeof content === 'string' && content.length > 0) {
      chunks.push({ type: 'text-delta', delta: content })
    }

    const toolCalls = delta.tool_calls
    if (Array.isArray(toolCalls)) {
      for (const toolCall of toolCalls) applyToolCallDelta(toolCall, work)
    }
  }

  const finishReason = choice.finish_reason
  if (typeof finishReason === 'string' && finishReason.length > 0) {
    work.finishReason = mapFinishReason(finishReason, work.toolCalls.length > 0)
  }
}

function applyToolCallDelta(value: unknown, work: MutableSseState): void {
  if (!isRecord(value)) return

  const index = typeof value.index === 'number' ? value.index : 0
  const fn = isRecord(value.function) ? value.function : undefined
  const idFragment = typeof value.id === 'string' ? value.id : ''
  const nameFragment = fn !== undefined && typeof fn.name === 'string' ? fn.name : ''
  const argumentsFragment =
    fn !== undefined && typeof fn.arguments === 'string' ? fn.arguments : ''

  const existing = work.toolCalls.find((call) => call.index === index)
  if (existing === undefined) {
    work.toolCalls.push({
      index,
      id: idFragment,
      name: nameFragment,
      arguments: argumentsFragment,
    })
    return
  }

  if (existing.id.length === 0 && idFragment.length > 0) existing.id = idFragment
  existing.name = appendNameFragment(existing.name, nameFragment)
  existing.arguments += argumentsFragment
}

function emitToolCalls(work: MutableSseState, chunks: LlmStreamChunk[]): void {
  for (const call of work.toolCalls) {
    chunks.push({
      type: 'tool-call',
      callId: call.id.length > 0 ? call.id : `tool_call_${call.index}`,
      name: call.name,
      arguments: call.arguments,
    })
  }
  work.toolCalls = []
}

function appendNameFragment(base: string, fragment: string): string {
  if (fragment.length === 0 || base === fragment) return base
  if (base.length === 0) return fragment
  return base.endsWith(fragment) ? base : base + fragment
}

function mapFinishReason(value: string, hasToolCalls: boolean): LlmFinishReason {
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

function stripCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

function toMutable(state: DeepSeekSseState): MutableSseState {
  return {
    buffer: state.buffer,
    dataLines: [...state.dataLines],
    toolCalls: state.toolCalls.map((call) => ({ ...call })),
    finishReason: state.finishReason,
    usage: state.usage,
    completed: state.completed,
  }
}

function toImmutable(work: MutableSseState): DeepSeekSseState {
  return {
    buffer: work.buffer,
    dataLines: [...work.dataLines],
    toolCalls: work.toolCalls.map((call) => ({ ...call })),
    ...(work.finishReason === undefined ? {} : { finishReason: work.finishReason }),
    ...(work.usage === undefined ? {} : { usage: work.usage }),
    completed: work.completed,
  }
}
