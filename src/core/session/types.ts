/**
 * Session event vocabulary and read-model types.
 *
 * The log is the source of truth. Messages, request headers, tool history and
 * the surface are projections over the same ordered event stream.
 */

import type {
  LlmFinishReason,
  LlmMessage,
  LlmToolSchema,
  LlmUsage,
} from '../llm'

/** Stable session identifier. */
export type SessionId = string

/** Zero-based position in one session log. */
export type SessionSeq = number

/** Bump when the on-disk event shape changes incompatibly. */
export const SESSION_FORMAT_VERSION = 1

/** Metadata stored once at the head of a session. */
export interface SessionHeader {
  readonly version: number
  readonly id: SessionId
  readonly createdAt: number
  readonly cwd?: string
  readonly title?: string
  readonly parentSession?: SessionId
  /** True when the session starts from another session's prefix. */
  readonly isSeeded?: boolean
}

/** Why a turn closed. */
export type TurnEndReasonKind =
  | 'completed'
  | 'aborted'
  | 'error'
  | 'max-steps'
  | 'forked'
  | 'interrupted'

/** Structured turn terminator. */
export interface TurnEndReason {
  readonly kind: TurnEndReasonKind
  readonly message?: string
}

/** Provider/model settings captured for a request. */
export interface RequestConfig {
  readonly provider: string
  readonly model: string
  readonly temperature?: number
  readonly maxTokens?: number
}

/** A folded request header, suitable for replay and tool-history projection. */
export interface RequestHeader {
  readonly config: RequestConfig
  readonly tools?: readonly LlmToolSchema[]
}

/** Why a request header was emitted. */
export type RequestHeaderReason = 'initial' | 'change' | 'resume' | 'fork'

/**
 * Event payloads keyed by durable event name. Slash-separated names follow the
 * official harness vocabulary.
 */
export interface SessionEventMap {
  'turn/start': { readonly turn: number }
  'turn/end': { readonly turn: number; readonly reason: TurnEndReason }
  'step/start': { readonly turn: number; readonly step: number }
  'step/end': { readonly turn: number; readonly step: number }
  'system/message': {
    readonly turn: number
    readonly step: number
    readonly message: LlmMessage
  }
  'user/message': {
    readonly turn: number
    readonly step: number
    readonly message: LlmMessage
  }
  'assistant/message': {
    readonly turn: number
    readonly step: number
    readonly message: LlmMessage
    readonly finishReason: LlmFinishReason
    readonly usage?: LlmUsage
  }
  'tool/call': {
    readonly turn: number
    readonly step: number
    readonly callId: string
    readonly name: string
    readonly arguments: string
  }
  'tool/result': {
    readonly turn: number
    readonly step: number
    readonly message: LlmMessage
  }
  'request/header': {
    readonly header: RequestHeader
    readonly reason: RequestHeaderReason
  }
  'session/end-seed': {
    readonly parentSession?: SessionId
    readonly boundary: SessionSeq | null
  }
}

/** Every durable event name. */
export type SessionEventType = keyof SessionEventMap

/** Discriminated event envelope for one event type. */
export type SessionEvent<T extends SessionEventType = SessionEventType> = {
  readonly [K in T]: {
    readonly type: K
    readonly seq: SessionSeq
    readonly time: number
    readonly data: SessionEventMap[K]
  }
}[T]

/** Message-producing event names, in surface-projection order. */
export type SurfaceEventType =
  | 'system/message'
  | 'user/message'
  | 'assistant/message'
  | 'tool/result'

/** Options for creating a session. */
export interface SessionOptions {
  readonly id?: SessionId
  readonly cwd?: string
  readonly title?: string
  readonly parentSession?: SessionId
  readonly isSeeded?: boolean
  /** Prefix copied into a fork; must have contiguous, zero-based seq values. */
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: number
}

/** Alias kept for callers that used the skeleton's name. */
export type SessionMessage = LlmMessage

/** Narrow an unknown value to a model message. */
export function isSessionMessage(value: unknown): value is SessionMessage {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<SessionMessage>
  return typeof candidate.id === 'string' && Array.isArray(candidate.content)
}

/** Narrow an unknown value to an event envelope. */
export function isSessionEvent(value: unknown): value is SessionEvent {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<SessionEvent>
  return (
    typeof candidate.type === 'string' &&
    typeof candidate.seq === 'number' &&
    typeof candidate.time === 'number' &&
    typeof candidate.data === 'object' &&
    candidate.data !== null
  )
}
