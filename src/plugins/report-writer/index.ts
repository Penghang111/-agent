/**
 * Report-writer plugin entry.
 *
 * Plain module export (no Cordis in this project). It owns one capability tool —
 * `compose_report` — that lets an agent assemble a structured midterm lab report
 * from typed content blocks. Formatting is delegated to a pure renderer so the
 * layout is deterministic; the agent only supplies facts.
 */

import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import {
  COMPOSE_REPORT_DESCRIPTION,
  COMPOSE_REPORT_PARAMETERS,
  COMPOSE_REPORT_TOOL_NAME,
  createComposeReportTool,
} from './tool'
import { composeReport } from './render'
import type {
  ComposeReportInput,
  ComposeReportOutput,
  ReportBlock,
  ReportCover,
  ReportSection,
} from './types'

export const REPORT_WRITER_PLUGIN_NAME = 'report-writer'

export interface ReportWriterPlugin {
  readonly name: typeof REPORT_WRITER_PLUGIN_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
}

/** Create the plugin; each runtime gets a fresh tool instance. */
export function createReportWriterPlugin(): ReportWriterPlugin {
  const tool = createComposeReportTool()
  return {
    name: REPORT_WRITER_PLUGIN_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

export {
  COMPOSE_REPORT_DESCRIPTION,
  COMPOSE_REPORT_PARAMETERS,
  COMPOSE_REPORT_TOOL_NAME,
  createComposeReportTool,
} from './tool'
export { composeReport } from './render'
export type {
  ComposeReportInput,
  ComposeReportOutput,
  ReportBlock,
  ReportCover,
  ReportSection,
} from './types'
