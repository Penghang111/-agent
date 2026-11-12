/**
 * Crash/interruption repair.
 *
 * A truncated log can end inside a turn or step, or after an assistant emitted
 * tool calls but before their results were logged. Repair appends synthetic
 * closers only; it never edits existing events.
 */

import { getToolCalls, getToolResults, createToolResultMessage } from '../llm'
import type { SessionEvent, SessionEventType, TurnEndReason } from './types'

/** One detected consistency problem. */
export interface RepairIssue {
  readonly code:
    | 'open-turn'
    | 'open-step'
    | 'missing-tool-result'
  readonly message: string
  readonly turn?: number
  readonly step?: number
  readonly callId?: string
}

/** Outcome of planning repair events. */
export interface RepairReport {
  readonly issues: readonly RepairIssue[]
  readonly closers: readonly SessionEvent[]
  readonly healthy: boolean
}

interface PendingCall {
  readonly name: string
  readonly step: number
}

interface OpenTurnState {
  readonly turn: number
  step: number | null
  readonly pending: Map<string, PendingCall>
}

function syntheticEvent<T extends SessionEventType>(
  type: T,
  seq: number,
  time: number,
  data: SessionEvent<T>['data'],
): SessionEvent<T> {
  return { type, seq, time, data } as SessionEvent<T>
}

/**
 * Plan events that close an unfinished tail.
 *
 * Synthetic tool results use error content so a resumed model sees an explicit
 * failure instead of a dangling call. Returned seq values continue immediately
 * after the input log.
 */
export function openTurnClosers(
  events: readonly SessionEvent[],
  reason: TurnEndReason = { kind: 'interrupted' },
): SessionEvent[] {
  let open: OpenTurnState | undefined
  let openStep: number | null = null

  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        open = { turn: event.data.turn, step: null, pending: new Map() }
        openStep = null
        break
      case 'step/start':
        if (open !== undefined) {
          open.step = event.data.step
          openStep = event.data.step
        }
        break
      case 'step/end':
        if (open !== undefined) open.step = null
        openStep = null
        break
      case 'tool/call':
        if (open !== undefined) {
          open.pending.set(event.data.callId, {
            name: event.data.name,
            step: event.data.step,
          })
        }
        break
      case 'assistant/message':
        if (open !== undefined) {
          for (const call of getToolCalls(event.data.message)) {
            open.pending.set(call.id, { name: call.name, step: event.data.step })
          }
        }
        break
      case 'tool/result':
        if (open !== undefined) {
          for (const result of getToolResults(event.data.message)) {
            open.pending.delete(result.toolCallId)
          }
        }
        break
      case 'turn/end':
        open = undefined
        openStep = null
        break
      default:
        break
    }
  }

  if (open === undefined) return []

  const seq = events.length
  let time = events[events.length - 1]?.time ?? Date.now()
  const closers: SessionEvent[] = []
  const nextTime = () => {
    time += 1
    return time
  }

  for (const [callId, call] of open.pending) {
    const message = createToolResultMessage({
      id: `repair-result-${callId}`,
      toolCallId: callId,
      name: call.name,
      content: `Tool call did not complete before the turn was closed (${reason.kind}).`,
      isError: true,
    })
    closers.push(
      syntheticEvent('tool/result', seq + closers.length, nextTime(), {
        turn: open.turn,
        step: call.step,
        message,
      }),
    )
  }

  const lastStep = open.step ?? openStep
  if (lastStep !== null) {
    closers.push(
      syntheticEvent('step/end', seq + closers.length, nextTime(), {
        turn: open.turn,
        step: lastStep,
      }),
    )
  }
  closers.push(
    syntheticEvent('turn/end', seq + closers.length, nextTime(), {
      turn: open.turn,
      reason,
    }),
  )

  return closers
}

/** Inspect a log and return both detected issues and the synthetic closers. */
export function repairSession(
  events: readonly SessionEvent[],
  reason: TurnEndReason = { kind: 'interrupted' },
): RepairReport {
  const closers = openTurnClosers(events, reason)
  const issues: RepairIssue[] = []

  let openTurn: number | undefined
  let openStep: number | undefined
  for (const event of events) {
    if (event.type === 'turn/start') openTurn = event.data.turn
    else if (event.type === 'turn/end') openTurn = undefined
    else if (event.type === 'step/start') openStep = event.data.step
    else if (event.type === 'step/end') openStep = undefined
  }
  if (openTurn !== undefined) {
    issues.push({
      code: 'open-turn',
      message: `Turn ${openTurn} was not closed`,
      turn: openTurn,
    })
  }
  if (openStep !== undefined) {
    issues.push({
      code: 'open-step',
      message: `Step ${openStep} was not closed`,
      turn: openTurn,
      step: openStep,
    })
  }
  if (closers.some((event) => event.type === 'tool/result')) {
    issues.push({
      code: 'missing-tool-result',
      message: 'One or more tool calls lacked a durable result; synthetic errors were planned',
      ...(openTurn === undefined ? {} : { turn: openTurn }),
    })
  }

  return {
    issues,
    closers,
    healthy: issues.length === 0,
  }
}
