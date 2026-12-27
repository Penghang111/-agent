/**
 * Model selection projection.
 *
 * The compact harness stores the selected provider/model on the agent config.
 * Keeping the projection here leaves room for a host to add presets or routing
 * later without changing the turn request assembly.
 */

import type { AgentConfig } from './types'

/** Resolved model options for one turn. */
export interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly temperature?: number
  readonly maxTokens?: number
}

/** Project the model-related fields of an agent config. */
export function selectModel(config: AgentConfig): ModelSelection {
  return {
    provider: config.provider,
    model: config.model,
    ...(config.temperature === undefined ? {} : { temperature: config.temperature }),
    ...(config.maxTokens === undefined ? {} : { maxTokens: config.maxTokens }),
  }
}
