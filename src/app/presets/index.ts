/**
 * Preset registry and lookup.
 *
 * Even with one preset today, lookup is by id so new composition files can be
 * added without changing runtime.ts.
 */

import { benchPreset, setBenchPageFetchAllowed } from './bench'
import { defaultPreset } from './default'
import { opsPreset } from './ops'
import { DEFAULT_PRESET_ID } from './types'
import type { Preset } from './types'

const PRESETS: readonly Preset[] = [defaultPreset, opsPreset, benchPreset]

/** Resolve a preset by id; throws a readable error for unknown ids. */
export function getPreset(id: string = DEFAULT_PRESET_ID): Preset {
  const preset = PRESETS.find((candidate) => candidate.id === id)
  if (preset === undefined) {
    const available = PRESETS.map((candidate) => candidate.id).join('、')
    throw new Error(`未知 preset：${id}（可用：${available}）`)
  }
  return preset
}

/** List registered presets (useful for help/future UIs). */
export function listPresets(): readonly Preset[] {
  return PRESETS
}

export { benchPreset, defaultPreset, opsPreset, setBenchPageFetchAllowed }
export { BENCH_FILE_EXTENSIONS, BENCH_PRESET_ID } from './bench'
export * from './types'
