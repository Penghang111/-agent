/**
 * Agent-loop contracts.
 *
 * The loop owns one turn at a time: claim step inputs, assemble a request,
 * consume a model stream, execute tool calls, and close durable boundaries.
 * Queue policy lives one layer above in the agent runtime.
 */

import type { LlmMessage, LlmRuntime, LlmToolCallBlock } from '../llm'
import type { Scope } from '../scope'
import type { Session, TurnEndReason } from '../session'
import type { ToolRegistry } from '../tools'

/** Where one piece of user-visible input came from. */
export type AgentInputSource = 'user' | 'steer' | 'inject'

/** One input consumed by a turn or step. */
export interface AgentLoopInput {
  readonly content: string
  readonly source: AgentInputSource
}

/** Resolved options for one turn. */
export interface LoopOptions {
  readonly provider: string
  readonly model: string
  readonly maxSteps: number
  readonly maxConsecutiveToolFailures: number
  readonly systemPrompt: string
  readonly temperature?: number
  readonly maxTokens?: number
}

/** Outcome of a turn. */
export type TurnStatus =
  | 'completed'
  | 'aborted'
  | 'failed'
  | 'max-steps'
  | 'tool-failures'

/** Result returned to the runtime after durable boundaries are closed. */
export interface LoopTurnResult {
  readonly turn: number
  readonly status: TurnStatus
  readonly steps: number
  readonly response: string
  readonly reason: TurnEndReason
  readonly error?: string
}

/** Observable loop events for live UIs/log tailing. */
export type AgentLoopEvent =
  | { readonly type: 'turn/start'; readonly turn: number }
  | { readonly type: 'turn/end'; readonly turn: number; readonly reason: TurnEndReason }
  | { readonly type: 'step/start'; readonly turn: number; readonly step: number }
  | { readonly type: 'step/end'; readonly turn: number; readonly step: number }
  | {
      readonly type: 'assistant/delta'
      readonly turn: number
      readonly step: number
      readonly delta: string
    }
  | {
      readonly type: 'assistant/message'
      readonly turn: number
      readonly step: number
      readonly message: LlmMessage
    }
  | {
      readonly type: 'tool/call'
      readonly turn: number
      readonly step: number
      readonly call: LlmToolCallBlock
    }
  | {
      readonly type: 'tool/result'
      readonly turn: number
      readonly step: number
      readonly message: LlmMessage
    }
  | { readonly type: 'error'; readonly error: string }

/** Minimal event sink accepted by the loop (the emitter implements it). */
export interface AgentEventSink {
  emit(event: AgentLoopEvent): void
}

/** Everything needed to execute one turn. */
export interface LoopTurnRequest {
  readonly session: Session
  readonly llm: LlmRuntime
  readonly tools: ToolRegistry
  readonly scope: Scope
  readonly options: LoopOptions
  readonly initialInputs: readonly AgentLoopInput[]
  /** Drain steering/injection messages queued for the next step. */
  readonly claimStepInputs: () => readonly AgentLoopInput[]
  readonly signal: AbortSignal
  readonly events: AgentEventSink
}

/** Swappable turn executor. */
export interface AgentLoop {
  runTurn(request: LoopTurnRequest): Promise<LoopTurnResult>
}

/** Internal step markers useful for tests. */
export interface LoopState {
  readonly turn: number
  readonly step: number
  readonly maxSteps: number
}
