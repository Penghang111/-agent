/**
 * Turn request projection.
 *
 * Projects agent configuration plus live queue state into the immutable
 * request consumed by `AgentLoop`. No session events are written here.
 */

import type {
  AgentEventSink,
  AgentLoopInput,
  LoopTurnRequest,
} from '../agent-loop'
import type { Session } from '../session'
import { assembleSystemPrompt } from '../system-prompt'
import { selectModel } from './model-selection'
import type { AgentConfig } from './types'

/** Inputs needed to project one turn request. */
export interface TurnProjectionInput {
  readonly config: AgentConfig
  readonly session: Session
  readonly agentName: string
  readonly initialInputs: readonly AgentLoopInput[]
  readonly claimStepInputs: () => readonly AgentLoopInput[]
  readonly signal: AbortSignal
  readonly events: AgentEventSink
}

/** Build the immutable request for one Agent Loop turn. */
export function projectTurnRequest(input: TurnProjectionInput): LoopTurnRequest {
  const { config, session, agentName } = input
  const selection = selectModel(config)
  const tools = config.tools.schemas()
  const systemPrompt =
    config.systemPrompt ??
    assembleSystemPrompt({
      agentName,
      ...(config.instructions === undefined
        ? {}
        : { instructions: config.instructions }),
      cwd: config.cwd ?? session.header.cwd,
      scopeName: config.scope.name,
      tools,
    })

  return {
    session,
    llm: config.llm,
    tools: config.tools,
    scope: config.scope,
    options: {
      provider: selection.provider,
      model: selection.model,
      maxSteps: config.maxSteps ?? 8,
      maxConsecutiveToolFailures: config.maxConsecutiveToolFailures ?? 3,
      systemPrompt,
      ...(selection.temperature === undefined
        ? {}
        : { temperature: selection.temperature }),
      ...(selection.maxTokens === undefined
        ? {}
        : { maxTokens: selection.maxTokens }),
    },
    initialInputs: input.initialInputs,
    claimStepInputs: input.claimStepInputs,
    signal: input.signal,
    events: input.events,
  }
}
