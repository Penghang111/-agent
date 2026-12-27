/**
 * Report preset: mounts the report-writer skill so an agent can compose a
 * structured midterm lab report from typed content blocks.
 *
 * Kept separate from `default` so existing websearch/crawler/bench behaviour
 * and their tests stay untouched; select with `--preset report`.
 */

import { createReportWriterPlugin } from '../../plugins/report-writer'
import type { Preset } from './types'

export const REPORT_PRESET_ID = 'report'

export const reportPreset: Preset = {
  id: REPORT_PRESET_ID,
  description: 'Report-writer skill for agent-authored midterm lab reports.',
  tools: [() => createReportWriterPlugin()],
}
