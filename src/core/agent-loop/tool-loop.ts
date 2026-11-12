/**
 * Tool invocation batch.
 *
 * Each call is durably logged before execution and produces exactly one
 * model-visible result. Tool failures, unknown tools and malformed JSON become
 * error results so the model can recover rather than crashing the turn.
 */

import { errorMessage, serializeToolOutput, throwIfAborted } from '../../utils'
import { createToolResultMessage } from '../llm'
import type { LlmMessage, LlmToolCallBlock } from '../llm'
import type { Scope } from '../scope'
import type { Session } from '../session'
import type { ToolRegistry } from '../tools'
import type { AgentEventSink } from './types'

/** Input for one sequential tool batch. */
export interface ToolBatchRequest {
  readonly calls: readonly LlmToolCallBlock[]
  readonly session: Session
  readonly tools: ToolRegistry
  readonly scope: Scope
  readonly signal: AbortSignal
  readonly turn: number
  readonly step: number
  readonly events?: AgentEventSink
}

/** Batch outcome. Result formatting is preserved in call order. */
export interface ToolBatchResult {
  readonly results: readonly LlmMessage[]
  readonly errorCount: number
}

/**
 * Execute calls sequentially.
 *
 * Sequential execution keeps the append-only log deterministic. The official
 * harness supports concurrency-safe batches; that optimization is deliberately
 * omitted here.
 */
export async function executeToolCalls(request: ToolBatchRequest): Promise<ToolBatchResult> {
  const results: LlmMessage[] = []
  let errorCount = 0

  for (const call of request.calls) {
    request.session.append('tool/call', {
      turn: request.turn,
      step: request.step,
      callId: call.id,
      name: call.name,
      arguments: call.arguments,
    })
    request.events?.emit({
      type: 'tool/call',
      turn: request.turn,
      step: request.step,
      call,
    })

    const finish = (content: string, isError: boolean): void => {
      if (isError) errorCount += 1
      const message = createToolResultMessage({
        toolCallId: call.id,
        name: call.name,
        content,
        isError,
      })
      results.push(message)
      request.session.append('tool/result', {
        turn: request.turn,
        step: request.step,
        message,
      })
      request.events?.emit({
        type: 'tool/result',
        turn: request.turn,
        step: request.step,
        message,
      })
    }

    if (request.signal.aborted) {
      finish(`Tool call "${call.name}" was aborted before execution.`, true)
      continue
    }

    const tool = request.tools.get(call.name)
    if (tool === undefined) {
      finish(`Unknown tool "${call.name}".`, true)
      continue
    }

    let input: unknown
    try {
      input = call.arguments.trim().length === 0 ? {} : JSON.parse(call.arguments)
    } catch (error) {
      finish(`Invalid JSON arguments for tool "${call.name}": ${errorMessage(error)}`, true)
      continue
    }

    try {
      throwIfAborted(request.signal)
      const output = await tool.execute(input, {
        scope: request.scope,
        sessionId: request.session.id,
        callId: call.id,
        signal: request.signal,
      })
      finish(serializeToolOutput(output), false)
    } catch (error) {
      finish(`Tool "${call.name}" failed: ${errorMessage(error)}`, true)
    }
  }

  return { results, errorCount }
}
