/**
 * Vision plugin entry: host-injected image analysis as a registered tool.
 */

import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import {
  ANALYZE_IMAGE_DESCRIPTION,
  ANALYZE_IMAGE_TOOL_NAME,
  createImageAnalysisTool,
  DEFAULT_IMAGE_ANALYSIS_MAX_CHARS,
  DEFAULT_IMAGE_QUESTION,
} from './tool'
import type {
  ImageAnalysisInput,
  ImageAnalysisOutput,
  ImageAnalysisToolOptions,
  ImageAnalyzer,
} from './tool'

export interface VisionPlugin {
  readonly name: typeof ANALYZE_IMAGE_TOOL_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
}

export function createVisionPlugin(
  options: ImageAnalysisToolOptions,
): VisionPlugin {
  const tool = createImageAnalysisTool(options)
  return {
    name: ANALYZE_IMAGE_TOOL_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

export {
  ANALYZE_IMAGE_DESCRIPTION,
  ANALYZE_IMAGE_TOOL_NAME,
  createImageAnalysisTool,
  DEFAULT_IMAGE_ANALYSIS_MAX_CHARS,
  DEFAULT_IMAGE_QUESTION,
}
export type {
  ImageAnalysisInput,
  ImageAnalysisOutput,
  ImageAnalysisToolOptions,
  ImageAnalyzer,
}
