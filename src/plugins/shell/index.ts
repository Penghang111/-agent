/**
 * Shell plugin entry: one narrow read-only shell tool.
 */

import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { createShellTool, SHELL_TOOL_NAME } from './tool'
import type { ShellInput, ShellOutput, ShellToolOptions } from './tool'

export interface ShellPlugin {
  readonly name: typeof SHELL_TOOL_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
}

export function createShellPlugin(
  options: ShellToolOptions = {},
): ShellPlugin {
  const tool = createShellTool(options)
  return {
    name: SHELL_TOOL_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

export {
  createShellTool,
  DEFAULT_SHELL_MAX_OUTPUT_CHARS,
  DEFAULT_SHELL_TIMEOUT_MS,
  SHELL_CWD,
  SHELL_DESCRIPTION,
  SHELL_TOOL_NAME,
} from './tool'
export type { ShellInput, ShellOutput, ShellToolOptions } from './tool'
