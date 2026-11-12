/**
 * Runtime-facing agent contracts.
 *
 * These types describe the live handle returned by `createAgent()` and the
 * queue/runtime state it exposes. Construction options live in `types.ts`.
 */

import type { AgentLoopInput, TurnStatus } from '../agent-loop'
import type { Session } from '../session'

/** Public liveness state. */
export type AgentStatus = 'idle' | 'running'

/** One item waiting in either queue. */
export type QueuedInput = AgentLoopInput

/** Final result of draining queued work for `run()`. */
export interface AgentRunResult {
  readonly response: string
  readonly status: TurnStatus
}

/** The public handle returned by `createAgent()`. */
export interface Agent {
  readonly session: Session
  readonly status: AgentStatus

  /** Next turn; wakes the driver. */
  followup(content: string): void
  /** Next step of the current turn; wakes the driver. */
  steer(content: string): void
  /** Next step without waking an idle agent. */
  inject(content: string): void
  /** Abort the active turn and drop queued input. */
  cancel(reason?: string): void
  /** Resolve when the current driver has settled. */
  whenIdle(): Promise<void>
  /** Enqueue one followup, drain, and return the last turn result. */
  run(prompt: string): Promise<AgentRunResult>
}
