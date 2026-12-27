/**
 * DeepSeek-Harness-inspired turn/step loop.
 *
 * One turn may contain several steps. A step is one model request followed by
 * any tool batch it requested. The loop never stores a separate transcript:
 * every boundary and message is appended to the Session log, then derived back
 * for the next request.
 */

import { errorMessage, throwIfAborted } from '../../utils'
import {
  assembleAssistantMessage,
  createLlmMessage,
  getMessageText,
  getToolCalls,
  getToolResults,
} from '../llm'
import type { LlmRequest, LlmStreamChunk } from '../llm'
import type { Session, TurnEndReason } from '../session'
import { executeToolCalls } from './tool-loop'
import type {
  AgentLoop,
  LoopTurnRequest,
  LoopTurnResult,
  TurnStatus,
} from './types'

export * from './types'
export * from './event-emitter'
export * from './tool-loop'

function isAbort(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  return error instanceof Error && error.name === 'AbortError'
}

function ensureSystemPrompt(
  session: Session,
  prompt: string,
  turn: number,
  step: number,
): void {
  const previous = [...session.events]
    .reverse()
    .find((event) => event.type === 'system/message')
  if (
    previous !== undefined &&
    previous.type === 'system/message' &&
    getMessageText(previous.data.message) === prompt
  ) {
    return
  }
  const message = createLlmMessage('system', prompt)
  session.append('system/message', { turn, step, message })
}

/** Default sequential tool-using loop. */
export class DefaultAgentLoop implements AgentLoop {
  async runTurn(request: LoopTurnRequest): Promise<LoopTurnResult> {
    const { session, options, signal, events } = request
    if (request.initialInputs.length === 0) {
      return {
        turn: session.nextTurnNumber(),
        status: 'completed',
        steps: 0,
        response: '',
        reason: { kind: 'completed' },
      }
    }

    const turn = session.nextTurnNumber()
    session.append('turn/start', { turn })
    events.emit({ type: 'turn/start', turn })

    let step = 0
    let response = ''
    let pendingInputs = [...request.initialInputs]
    let continueFromTools = false
    let consecutiveToolFailures = 0
    let reason: TurnEndReason = { kind: 'completed' }

    try {
      while (true) {
        throwIfAborted(signal)

        if (step > 0) {
          const queued = request.claimStepInputs()
          if (queued.length > 0) pendingInputs.push(...queued)
          else if (!continueFromTools) break
        }

        if (pendingInputs.length === 0 && !continueFromTools) break
        if (step >= options.maxSteps) {
          reason = {
            kind: 'max-steps',
            message: `Turn reached maxSteps=${options.maxSteps}`,
          }
          break
        }

        step += 1
        const currentTurn = turn
        const currentStep = step
        session.append('step/start', { turn: currentTurn, step: currentStep })
        events.emit({ type: 'step/start', turn: currentTurn, step: currentStep })

        try {
          ensureSystemPrompt(session, options.systemPrompt, currentTurn, currentStep)

          for (const input of pendingInputs) {
            const message = createLlmMessage('user', input.content)
            session.append('user/message', {
              turn: currentTurn,
              step: currentStep,
              message,
            })
          }
          pendingInputs = []

          const tools = request.tools.schemas()

          const modelRequest: LlmRequest = {
            model: options.model,
            messages: session.deriveMessages(),
            ...(tools.length === 0 ? {} : { tools }),
            ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
            ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
            sessionId: session.id,
          }

          const chunks: LlmStreamChunk[] = []
          for await (const chunk of request.llm.stream(
            options.provider,
            modelRequest,
            signal,
          )) {
            throwIfAborted(signal)
            chunks.push(chunk)
            if (chunk.type === 'text-delta') {
              events.emit({
                type: 'assistant/delta',
                turn: currentTurn,
                step: currentStep,
                delta: chunk.delta,
              })
            }
          }

          const assembled = assembleAssistantMessage(chunks)
          throwIfAborted(signal)
          response = assembled.text

          session.append('assistant/message', {
            turn: currentTurn,
            step: currentStep,
            message: assembled.message,
            finishReason: assembled.finishReason,
            ...(assembled.usage === undefined ? {} : { usage: assembled.usage }),
          })
          events.emit({
            type: 'assistant/message',
            turn: currentTurn,
            step: currentStep,
            message: assembled.message,
          })

          const calls = getToolCalls(assembled.message)
          continueFromTools = calls.length > 0
          if (continueFromTools) {
            const batch = await executeToolCalls({
              calls,
              session,
              tools: request.tools,
              scope: request.scope,
              signal,
              turn: currentTurn,
              step: currentStep,
              events,
            })
            for (const result of batch.results) {
              const failed = getToolResults(result).some(
                (toolResult) => toolResult.isError === true,
              )
              consecutiveToolFailures = failed ? consecutiveToolFailures + 1 : 0
            }
            if (consecutiveToolFailures >= options.maxConsecutiveToolFailures) {
              reason = {
                kind: 'tool-failure-limit',
                message: `Turn reached maxConsecutiveToolFailures=${options.maxConsecutiveToolFailures}`,
              }
              break
            }
          }
        } finally {
          session.append('step/end', { turn: currentTurn, step: currentStep })
          events.emit({ type: 'step/end', turn: currentTurn, step: currentStep })
        }
      }

      const status: TurnStatus =
        reason.kind === 'max-steps'
          ? 'max-steps'
          : reason.kind === 'tool-failure-limit'
            ? 'tool-failures'
            : 'completed'
      session.append('turn/end', { turn, reason })
      events.emit({ type: 'turn/end', turn, reason })
      return { turn, status, steps: step, response, reason }
    } catch (error) {
      const aborted = isAbort(error, signal)
      const failure: TurnEndReason = {
        kind: aborted ? 'aborted' : 'error',
        message: errorMessage(error),
      }
      session.append('turn/end', { turn, reason: failure })
      events.emit({ type: 'turn/end', turn, reason: failure })
      if (!aborted) events.emit({ type: 'error', error: failure.message ?? 'Unknown error' })
      return {
        turn,
        status: aborted ? 'aborted' : 'failed',
        steps: step,
        response,
        reason: failure,
        ...(failure.message === undefined ? {} : { error: failure.message }),
      }
    }
  }
}

/** Create the default loop implementation. */
export function createAgentLoop(): AgentLoop {
  return new DefaultAgentLoop()
}
