/**
 * Agent package entry.
 *
 * `dispatch.ts` owns live queues; `projection.ts` builds turn requests;
 * `model-selection.ts` resolves model options; `runtime-types.ts` holds the
 * public runtime handle contracts.
 */

export type { AgentConfig } from './types'
export type {
  Agent,
  AgentRunResult,
  AgentStatus,
  QueuedInput,
} from './runtime-types'
export { RuntimeAgent, createAgent } from './dispatch'
