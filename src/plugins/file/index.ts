/**
 * File plugin entry: controlled read_file / write_file tools.
 */

import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { createFilePlugin } from './tool'

export interface FilePlugin {
  readonly name: 'file'
  readonly tools: readonly ToolDefinition[]
  register(registry: ToolRegistry): () => void
}

export { createFilePlugin }
export {
  createReadFileTool,
  createWriteFileTool,
  DEFAULT_FILE_ROOT,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_READ_CHARS,
  DEFAULT_READ_CHARS_LIMIT,
  READ_FILE_DESCRIPTION,
  READ_FILE_TOOL_NAME,
  WRITE_FILE_DESCRIPTION,
  WRITE_FILE_TOOL_NAME,
} from './tool'
export type {
  FileToolOptions,
  ReadFileInput,
  ReadFileOutput,
  WriteFileInput,
  WriteFileOutput,
} from './tool'
