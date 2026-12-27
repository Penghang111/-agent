/**
 * Typed, observer-isolated event emitter for live loop events.
 *
 * A throwing UI subscriber must not abort the model request or leave a turn
 * open, so listener failures are contained. The generic parameter lets the
 * agent layer add status/cancellation events on the same channel.
 */

import type { AgentLoopEvent } from './types'

/** Listener signature. */
export type AgentEventListener<E = AgentLoopEvent> = (event: E) => void

/** Returned by subscriptions. */
export interface EventSubscription {
  unsubscribe(): void
}

/** Emitter contract exposed by an agent. */
export interface AgentEventEmitter<E = AgentLoopEvent> {
  on(listener: AgentEventListener<E>): () => void
  once(listener: AgentEventListener<E>): () => void
  off(listener: AgentEventListener<E>): void
  emit(event: E): void
  listenerCount(): number
  clear(): void
}

/** Create an isolated emitter. */
export function createAgentEventEmitter<E = AgentLoopEvent>(): AgentEventEmitter<E> {
  const listeners = new Set<AgentEventListener<E>>()

  return {
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    once(listener) {
      const wrapped: AgentEventListener<E> = (event) => {
        listeners.delete(wrapped)
        listener(event)
      }
      listeners.add(wrapped)
      return () => listeners.delete(wrapped)
    },
    off(listener) {
      listeners.delete(listener)
    },
    emit(event) {
      for (const listener of [...listeners]) {
        try {
          listener(event)
        } catch {
          // Observers are isolated from the durable agent loop.
        }
      }
    },
    listenerCount: () => listeners.size,
    clear() {
      listeners.clear()
    },
  }
}

/** Subscribe and return the unsubscribe function directly. */
export function subscribe<E>(
  emitter: AgentEventEmitter<E>,
  listener: AgentEventListener<E>,
): () => void {
  return emitter.on(listener)
}
