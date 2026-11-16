/**
 * Agent Harness public entry.
 *
 * The implementation follows the core mechanics of DeepSeek Harness: an
 * append-only session log, derived model history, turn/step execution, live
 * input queues, streaming adapters, tool calls, and repair.
 */

export * from './core/agent'
export * from './core/agent-loop'
export * from './core/llm'
export * from './core/scope'
export * from './core/session'
export * from './plugins/attachment'
export * from './core/tools'
export * from './utils'
export * from './core/system-prompt'

/** 框架描述信息。 */
export interface HarnessDescriptor {
  readonly name: string
  readonly version: string
  readonly modules: readonly string[]
}

/** 统一导出入口暴露的框架实例。 */
export interface AgentHarness {
  readonly descriptor: HarnessDescriptor
  readonly status: 'ready'
}

/** 创建框架描述信息。 */
export function createHarnessDescriptor(version = '0.2.0'): HarnessDescriptor {
  return {
    name: 'agent-harness',
    version,
    modules: [
      'agent',
      'agent-loop',
      'llm',
      'scope',
      'session',
      'attachment',
      'tools',
      'utils',
      'system-prompt',
    ],
  }
}

/** 创建框架实例；核心运行时已可执行。 */
export function createAgentHarness(version = '0.2.0'): AgentHarness {
  return {
    descriptor: createHarnessDescriptor(version),
    status: 'ready',
  }
}
