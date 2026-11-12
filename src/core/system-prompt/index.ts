/**
 * System-prompt assembly.
 *
 * The prompt is a deterministic projection of agent configuration and the
 * tool registry visible at this step. Tool schemas remain in the request; the
 * prompt only explains how to use them.
 */

import type { LlmToolSchema } from '../llm'

/** One named prompt section. */
export interface SystemPromptSection {
  readonly title: string
  readonly body: string
}

/** Inputs used to assemble a prompt. */
export interface SystemPromptInput {
  readonly agentName?: string
  readonly instructions?: string
  readonly cwd?: string
  readonly scopeName?: string
  readonly tools?: readonly LlmToolSchema[]
  readonly extraSections?: readonly SystemPromptSection[]
}

/** Render a tool index without duplicating the full JSON schemas. */
export function renderToolIndex(tools: readonly LlmToolSchema[]): string {
  if (tools.length === 0) return 'No tools are available in this turn.'
  return [
    'Available tools:',
    ...tools.map((tool) => `- ${tool.name}: ${tool.description}`),
  ].join('\n')
}

/** Assemble the final system prompt text. */
export function assembleSystemPrompt(input: SystemPromptInput = {}): string {
  const name = input.agentName?.trim() || 'Agent Harness'
  const sections: SystemPromptSection[] = [
    {
      title: 'Identity',
      body: `You are ${name}, a tool-using agent running in a TypeScript harness.`,
    },
    {
      title: 'Operating rules',
      body: [
        'Answer the user using the conversation history and available tools.',
        'Call a tool only when it is needed; never invent tool results.',
        'After tool results arrive, either call another tool or give a final answer.',
        'If a tool fails, explain or recover instead of pretending it succeeded.',
      ].join('\n'),
    },
  ]

  const instructions = input.instructions?.trim()
  if (instructions !== undefined && instructions.length > 0) {
    sections.push({ title: 'Agent instructions', body: instructions })
  }

  const environment = [
    input.cwd === undefined ? undefined : `Working directory: ${input.cwd}`,
    input.scopeName === undefined ? undefined : `Scope: ${input.scopeName}`,
  ].filter((line): line is string => line !== undefined)
  if (environment.length > 0) {
    sections.push({ title: 'Environment', body: environment.join('\n') })
  }

  if (input.tools !== undefined) {
    sections.push({ title: 'Tools', body: renderToolIndex(input.tools) })
  }

  for (const section of input.extraSections ?? []) {
    sections.push({ title: section.title, body: section.body })
  }

  return sections.map((section) => `## ${section.title}\n${section.body}`).join('\n\n')
}

/** Compatibility alias. */
export function renderSystemPrompt(input: SystemPromptInput = {}): string {
  return assembleSystemPrompt(input)
}
