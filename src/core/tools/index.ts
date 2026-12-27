/**
 * Tool contracts and in-memory registry.
 *
 * Tools declare a model-facing JSON schema and an executor. The agent loop owns
 * invocation order and logging; this module owns lookup and registration.
 */

import type { LlmToolSchema } from '../llm'
import type { Scope } from '../scope'

/** Execution context handed to every tool. */
export interface ToolContext {
  readonly scope: Scope
  readonly sessionId: string
  readonly callId: string
  /** Cancellation of the enclosing turn. Tools should forward it to I/O. */
  readonly signal: AbortSignal
}

/** Model-facing tool metadata plus its executor. */
export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  execute(input: unknown, context: ToolContext): Promise<unknown>
}

/** Registration record returned by a registry lookup. */
export interface RegisteredTool {
  readonly definition: ToolDefinition
  readonly dispose: () => void
}

/** Mutable registry owned by an agent composition. */
export interface ToolRegistry {
  register(tool: ToolDefinition): () => void
  get(name: string): ToolDefinition | undefined
  require(name: string): ToolDefinition
  list(): readonly ToolDefinition[]
  schemas(): readonly LlmToolSchema[]
  has(name: string): boolean
}

/** Input accepted by the strongly typed {@link defineTool} helper. */
export interface DefineToolInput<Input, Output> {
  readonly name: string
  readonly description: string
  readonly parameters?: Readonly<Record<string, unknown>>
  execute(input: Input, context: ToolContext): Promise<Output>
}

/** Default schema for tools that only accept an open JSON object. */
export const OPEN_OBJECT_SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  properties: {},
  additionalProperties: true,
})

const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/

/**
 * Define a tool with typed input while keeping the registry's uniform runtime
 * signature. Input validation is intentionally the tool's responsibility.
 */
export function defineTool<Input, Output>(
  config: DefineToolInput<Input, Output>,
): ToolDefinition {
  if (!TOOL_NAME_PATTERN.test(config.name)) {
    throw new Error(`Invalid tool name "${config.name}"`)
  }
  if (config.description.trim().length === 0) {
    throw new Error(`Tool "${config.name}" requires a description`)
  }
  return {
    name: config.name,
    description: config.description,
    parameters: Object.freeze({ ...(config.parameters ?? OPEN_OBJECT_SCHEMA) }),
    execute: (input, context) => config.execute(input as Input, context),
  }
}

/** Create a fresh tool registry. Duplicate names are rejected. */
export function createToolRegistry(initial: readonly ToolDefinition[] = []): ToolRegistry {
  const tools = new Map<string, ToolDefinition>()

  const register = (tool: ToolDefinition): (() => void) => {
    if (!TOOL_NAME_PATTERN.test(tool.name)) throw new Error(`Invalid tool name "${tool.name}"`)
    if (tools.has(tool.name)) throw new Error(`Tool "${tool.name}" is already registered`)
    tools.set(tool.name, tool)
    return () => {
      if (tools.get(tool.name) === tool) tools.delete(tool.name)
    }
  }

  for (const tool of initial) register(tool)

  return {
    register,
    get: (name) => tools.get(name),
    require(name) {
      const tool = tools.get(name)
      if (tool === undefined) throw new Error(`Unknown tool "${name}"`)
      return tool
    },
    list: () => [...tools.values()],
    schemas: () =>
      [...tools.values()].map((tool) =>
        Object.freeze({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        }),
      ),
    has: (name) => tools.has(name),
  }
}

/** Placeholder tool retained for examples that only need a valid registry. */
export function createNoopTool(name = 'noop'): ToolDefinition {
  return defineTool<Record<string, unknown>, null>({
    name,
    description: 'Does nothing and returns null.',
    execute: async () => null,
  })
}
