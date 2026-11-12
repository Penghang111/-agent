/**
 * Agent construction contracts.
 *
 * The agent is only a queue owner: it collects input, runs one driver at a
 * time, and delegates every model/tool action to the Agent Loop. Session
 * events are the observable channel; there is no second agent event system.
 */

import type { LlmRuntime } from '../llm'
import type { Scope } from '../scope'
import type { Session } from '../session'
import type { ToolRegistry } from '../tools'

/** Complete agent construction options. */
export interface AgentConfig {
  readonly name?: string
  readonly instructions?: string
  readonly provider: string
  readonly model: string
  readonly llm: LlmRuntime
  readonly scope: Scope
  readonly tools: ToolRegistry
  readonly session?: Session
  /** Override the assembled system prompt. */
  readonly systemPrompt?: string
  readonly maxSteps?: number
  /** Stop a turn after this many consecutive failed tool results. */
  readonly maxConsecutiveToolFailures?: number
  readonly temperature?: number
  readonly maxTokens?: number
  readonly cwd?: string
}
