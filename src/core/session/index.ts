/**
 * Append-only Session log and in-memory store.
 *
 * Events are the only mutable input. Every read model (messages, surface,
 * request header, tool declarations) is folded on demand from the log, so a
 * fork/replay cannot drift from durable state.
 */

import { cloneJson, createId, deepFreeze } from '../../utils'
import {
  createLlmMessage,
} from '../llm'
import type { LlmMessage, LlmRole } from '../llm'
import { isKnownSessionEventType } from './known-event-types'
import { openTurnClosers } from './repair'
import type {
  SessionEvent,
  SessionEventMap,
  SessionEventType,
  SessionHeader,
  SessionId,
  SessionOptions,
  SessionSeq,
  TurnEndReason,
} from './types'
import { SESSION_FORMAT_VERSION, isSessionEvent } from './types'

export * from './types'
export * from './known-event-types'
export * from './repair'

/** Durable event observer used by persistence/UI adapters. */
export type SessionEventListener = (event: SessionEvent) => void

function sealSeed(seed: readonly SessionEvent[]): SessionEvent[] {
  return seed.map((event, index) => {
    if (!isSessionEvent(event)) throw new Error(`Seed event at index ${index} is malformed`)
    if (event.seq !== index) {
      throw new Error(`Seed event at index ${index} has seq ${event.seq}; expected ${index}`)
    }
    if (!isKnownSessionEventType(event.type)) {
      throw new Error(`Seed event at index ${index} has unknown type "${event.type}"`)
    }
    return deepFreeze(cloneJson(event))
  })
}

function createHeader(options: SessionOptions = {}): SessionHeader {
  return Object.freeze({
    version: SESSION_FORMAT_VERSION,
    id: options.id ?? createId('session'),
    createdAt: Date.now(),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
    ...(options.isSeeded === true ? { isSeeded: true } : {}),
  })
}

/**
 * One append-only conversation log.
 *
 * Use `append()` for every state transition. Never mutate `events`; the getter
 * is readonly and returned events are deeply frozen.
 */
export class Session {
  readonly header: SessionHeader
  private readonly log: SessionEvent[]
  private readonly listeners = new Set<SessionEventListener>()
  private readonly inherited: number

  constructor(header: SessionHeader, seed: readonly SessionEvent[] = [], inheritedEventCount = 0) {
    if (header.version !== SESSION_FORMAT_VERSION) {
      throw new Error(
        `Unsupported session format ${header.version}; expected ${SESSION_FORMAT_VERSION}`,
      )
    }
    if (header.id.trim().length === 0) throw new Error('Session id must not be empty')
    if (inheritedEventCount < 0 || inheritedEventCount > seed.length) {
      throw new Error('inheritedEventCount must be within the seed length')
    }
    this.header = Object.freeze({ ...header })
    this.log = sealSeed(seed)
    this.inherited = inheritedEventCount
  }

  get id(): SessionId {
    return this.header.id
  }

  /** Number of durable events. The next event receives this seq. */
  get seq(): SessionSeq {
    return this.log.length
  }

  /** Number of events copied from a parent at fork time. */
  get inheritedEventCount(): number {
    return this.inherited
  }

  /** Read-only view of the append-only log. */
  get events(): readonly SessionEvent[] {
    return this.log
  }

  /** Append one immutable event and notify observers. */
  append<T extends SessionEventType>(type: T, data: SessionEventMap[T]): SessionEvent<T> {
    if (!isKnownSessionEventType(type)) {
      throw new Error(`Unknown session event type "${type}"`)
    }
    const event = deepFreeze({
      type,
      seq: this.log.length,
      time: Date.now(),
      data: cloneJson(data),
    }) as SessionEvent<T>
    this.log.push(event as SessionEvent)
    for (const listener of this.listeners) listener(event as SessionEvent)
    return event
  }

  /** Subscribe to appended events; returns an unsubscribe function. */
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Derive the exact model-visible history from message events. */
  deriveMessages(): readonly LlmMessage[] {
    const messages: LlmMessage[] = []
    for (const event of this.log) {
      if (
        event.type === 'system/message' ||
        event.type === 'user/message' ||
        event.type === 'assistant/message' ||
        event.type === 'tool/result'
      ) {
        messages.push(event.data.message)
      }
    }
    return messages
  }

  /** Next turn number (turn numbers start at 1). */
  nextTurnNumber(): number {
    let last = 0
    for (const event of this.log) {
      if (event.type === 'turn/start') last = Math.max(last, event.data.turn)
    }
    return last + 1
  }

  /** Turn/step currently open, if the log is truncated mid-execution. */
  openFrame(): { readonly turn: number; readonly step: number | null } | undefined {
    let frame: { turn: number; step: number | null } | undefined
    for (const event of this.log) {
      if (event.type === 'turn/start') frame = { turn: event.data.turn, step: null }
      else if (event.type === 'turn/end') frame = undefined
      else if (event.type === 'step/start' && frame !== undefined) {
        frame = { turn: frame.turn, step: event.data.step }
      } else if (event.type === 'step/end' && frame !== undefined) {
        frame = { turn: frame.turn, step: null }
      }
    }
    return frame
  }

  /** Close an unfinished tail by appending repair events. */
  repair(reason: TurnEndReason = { kind: 'interrupted' }): readonly SessionEvent[] {
    const closers = openTurnClosers(this.log, reason)
    const appended: SessionEvent[] = []
    for (const closer of closers) {
      const event = this.append(closer.type, closer.data as never)
      appended.push(event as SessionEvent)
    }
    return appended
  }
}

/** Create a standalone session (not registered in a store). */
export function createSession(options: SessionOptions = {}): Session {
  const seed = options.seed ?? []
  return new Session(createHeader(options), seed, options.inheritedEventCount ?? 0)
}

/** In-memory session registry. */
export class SessionStore {
  private readonly sessions = new Map<SessionId, Session>()

  create(options: SessionOptions = {}): Session {
    const session = createSession(options)
    if (this.sessions.has(session.id)) throw new Error(`Session "${session.id}" already exists`)
    this.sessions.set(session.id, session)
    return session
  }

  get(id: SessionId): Session | undefined {
    return this.sessions.get(id)
  }

  require(id: SessionId): Session {
    const session = this.sessions.get(id)
    if (session === undefined) throw new Error(`Unknown session "${id}"`)
    return session
  }

  list(): readonly Session[] {
    return [...this.sessions.values()]
  }

  remove(id: SessionId): boolean {
    return this.sessions.delete(id)
  }
}

/** Create an in-memory session store. */
export function createSessionStore(): SessionStore {
  return new SessionStore()
}

/** Compatibility helper: build a model message for a session event. */
export function createSessionMessage(role: LlmRole, content: string): LlmMessage {
  return createLlmMessage(role, content)
}

/** Options for {@link appendSessionMessage}. */
export interface AppendSessionMessageOptions {
  readonly turn: number
  readonly step: number
}

/** Append a plain system/user/assistant text message to a session. */
export function appendSessionMessage(
  session: Session,
  role: 'system' | 'user' | 'assistant',
  content: string,
  options: AppendSessionMessageOptions,
): SessionEvent {
  const message = createLlmMessage(role, content)
  if (role === 'system') {
    return session.append('system/message', { ...options, message })
  }
  if (role === 'user') {
    return session.append('user/message', { ...options, message })
  }
  return session.append('assistant/message', {
    ...options,
    message,
    finishReason: 'stop',
  })
}
