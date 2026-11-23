/**
 * App-layer preset contracts.
 *
 * A preset is host configuration: one id decides which tool plugins are mounted
 * into the agent registry. It is inspired by the official DSH preset idea but
 * intentionally does not bring in Cordis, YAML, skills or persona plugins.
 */

import type { ToolRegistry } from '../../core/tools'

export const DEFAULT_PRESET_ID = 'default'

/** Minimal registerable plugin shape shared by websearch/crawler. */
export interface ToolPlugin {
  register(registry: ToolRegistry): () => void
}

/** Factories create fresh tool instances for each runtime. */
export type ToolPluginFactory = () => ToolPlugin

export interface Preset {
  readonly id: string
  readonly description?: string
  /**
   * Factories whose `register()` mounts capability tools. The runtime calls
   * each factory once per runtime, preserving per-runtime state.
   */
  readonly tools: readonly ToolPluginFactory[]
  /** Reserved for a future prompt/persona segment; not consumed yet. */
  readonly persona?: string
  /** Reserved for future prompt composition; not consumed yet. */
  readonly prompt?: string
}
