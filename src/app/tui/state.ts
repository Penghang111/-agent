/**
 * Pure TUI state reducer.
 *
 * Durable history comes from `session.onEvent()`; live text comes from the
 * app-layer adapter observer (`runtime.onDelta`). No core changes are needed.
 */

import { getMessageText, getToolResults } from '../../core/llm/message'
import type { SessionEvent } from '../../core/session/types'

export type ToolStatus = 'pending' | 'success' | 'error'
export type TuiMode = 'chat' | 'session-picker'

export interface SessionPickerItem {
  readonly id: string
  readonly title: string
  readonly messageCount: number
  readonly updatedAt: number
}

export interface SessionPickerState {
  readonly items: readonly SessionPickerItem[]
  readonly selectedIndex: number
  readonly selectedId?: string
}

export interface UserItem {
  readonly kind: 'user'
  readonly id: string
  readonly text: string
}

export interface AssistantItem {
  readonly kind: 'assistant'
  readonly id: string
  readonly text: string
  readonly streaming: boolean
}

export interface ToolItem {
  readonly kind: 'tool'
  readonly id: string
  readonly callId: string
  readonly name: string
  readonly arguments: string
  readonly status: ToolStatus
  readonly summary?: string
  /** Wall-clock start from the durable tool/call event time (Unix ms). */
  readonly startedAt?: number
  /** Elapsed milliseconds between tool/call and tool/result. */
  readonly durationMs?: number
}

export interface ErrorItem {
  readonly kind: 'error'
  readonly id: string
  readonly text: string
}

/** Local command feedback; never persisted into a topic file. */
export interface NoticeItem {
  readonly kind: 'notice'
  readonly id: string
  readonly text: string
}

export type TranscriptItem =
  | UserItem
  | AssistantItem
  | ToolItem
  | ErrorItem
  | NoticeItem

export interface TuiMeta {
  readonly provider: string
  readonly model: string
  readonly traceSuffix: string
  readonly topicTitle?: string
}

export interface TuiState {
  readonly mode: TuiMode
  readonly picker?: SessionPickerState
  readonly provider: string
  readonly model: string
  readonly traceSuffix: string
  readonly topicTitle: string
  readonly turn: number
  readonly step: number
  readonly steps: number
  readonly items: readonly TranscriptItem[]
  /** Assistant text buffered from `assistant/delta` events. */
  readonly streamingText: string
  readonly streaming: boolean
  readonly busy: boolean
  /** Last turn-level error, rendered with the `✗` prefix. */
  readonly error?: string
}

/** Initial state; `turn 0` and empty transcript show the startup area. */
export function createInitialState(meta: TuiMeta): TuiState {
  return {
    mode: 'chat',
    provider: meta.provider,
    model: meta.model,
    traceSuffix: meta.traceSuffix,
    topicTitle: meta.topicTitle ?? '未命名',
    turn: 0,
    step: 0,
    steps: 0,
    items: [],
    streamingText: '',
    streaming: false,
    busy: false,
  }
}

/** Apply one durable session event. */
export function applySessionEvent(state: TuiState, event: SessionEvent): TuiState {
  switch (event.type) {
    case 'turn/start':
      return {
        ...state,
        turn: event.data.turn,
        step: 0,
        busy: true,
        streaming: false,
        streamingText: '',
        error: undefined,
      }

    case 'step/start':
      return {
        ...state,
        step: event.data.step,
        steps: state.steps + 1,
      }

    case 'user/message': {
      const text = getMessageText(event.data.message)
      if (text.length === 0) return state
      return push(state, {
        kind: 'user',
        id: `user-${event.seq}`,
        text,
      })
    }

    case 'assistant/message': {
      const finalText = getMessageText(event.data.message)
      const text = finalText.length > 0 ? finalText : state.streamingText
      const items = text.length === 0
        ? state.items
        : append(state.items, {
            kind: 'assistant',
            id: `assistant-${event.seq}`,
            text,
            streaming: false,
          })
      return {
        ...state,
        items,
        streamingText: '',
        streaming: false,
      }
    }

    case 'tool/call':
      return push(state, {
        kind: 'tool',
        id: `tool-${event.data.callId}-${event.seq}`,
        callId: event.data.callId,
        name: event.data.name,
        arguments: event.data.arguments,
        status: 'pending',
        startedAt: event.time,
      })

    case 'tool/result': {
      const result = getToolResults(event.data.message)[0]
      if (result === undefined) return state
      const status: ToolStatus = result.isError === true ? 'error' : 'success'
      const index = findToolIndex(state.items, result.toolCallId)
      if (index === -1) {
        return push(state, {
          kind: 'tool',
          id: `tool-${result.toolCallId}-${event.seq}`,
          callId: result.toolCallId,
          name: result.name,
          arguments: '',
          status,
          summary: result.content,
          startedAt: event.time,
          durationMs: 0,
        })
      }
      const items = state.items.map((item, itemIndex) =>
        itemIndex === index && item.kind === 'tool'
          ? {
              ...item,
              name: result.name.length > 0 ? result.name : item.name,
              status,
              summary: result.content,
              durationMs:
                item.startedAt === undefined
                  ? 0
                  : Math.max(0, event.time - item.startedAt),
            }
          : item,
      )
      return { ...state, items }
    }

    case 'turn/end': {
      const streamingItems =
        state.streamingText.length === 0
          ? state.items
          : append(state.items, {
              kind: 'assistant' as const,
              id: `assistant-final-${event.seq}`,
              text: state.streamingText,
              streaming: false,
            })
      return {
        ...state,
        items: streamingItems,
        streamingText: '',
        streaming: false,
        busy: false,
        ...(event.data.reason.kind === 'error'
          ? { error: event.data.reason.message ?? 'turn failed' }
          : event.data.reason.kind === 'max-steps' ||
              event.data.reason.kind === 'tool-failure-limit'
            ? { error: event.data.reason.message ?? `turn ended: ${event.data.reason.kind}` }
            : {}),
      }
    }

    case 'step/end':
    case 'system/message':
      return state
  }
}

/** Append one streamed text delta (from `runtime.onDelta`). */
export function applyDelta(state: TuiState, delta: string): TuiState {
  if (delta.length === 0) return state
  return {
    ...state,
    streamingText: state.streamingText + delta,
    streaming: true,
    busy: true,
  }
}

/** Record an exception that happened outside a durable turn-end event. */
export function markError(state: TuiState, message: string): TuiState {
  return {
    ...state,
    busy: false,
    streaming: false,
    error: message,
  }
}

/** Set the busy flag (e.g. immediately after submit, before turn/start). */
export function setBusy(state: TuiState, busy: boolean): TuiState {
  return { ...state, busy }
}

/** Append local slash-command feedback (not persisted). */
export function addNotice(state: TuiState, text: string): TuiState {
  return push(state, {
    kind: 'notice',
    id: `notice-${Date.now()}-${state.items.length}`,
    text,
  })
}

/** Set the status-bar topic title. */
export function setTopicTitle(state: TuiState, title: string): TuiState {
  return { ...state, topicTitle: title }
}

/** Open the session picker; chat items remain intact behind the picker. */
export function openSessionPicker(
  state: TuiState,
  items: readonly SessionPickerItem[],
  currentId?: string,
): TuiState {
  const currentIndex =
    currentId === undefined
      ? -1
      : items.findIndex((item) => item.id === currentId)
  const selectedIndex =
    items.length === 0 ? 0 : currentIndex >= 0 ? currentIndex : 0
  return {
    ...state,
    mode: 'session-picker',
    picker: {
      items: [...items],
      selectedIndex,
      ...(items[selectedIndex] === undefined
        ? {}
        : { selectedId: items[selectedIndex]?.id }),
    },
  }
}

/** Move the picker highlight by delta, clamped at both ends. */
export function moveSessionPicker(state: TuiState, delta: number): TuiState {
  if (state.mode !== 'session-picker' || state.picker === undefined) return state
  const { items, selectedIndex } = state.picker
  if (items.length === 0) return state
  const nextIndex = Math.max(
    0,
    Math.min(selectedIndex + Math.trunc(delta), items.length - 1),
  )
  return {
    ...state,
    picker: {
      ...state.picker,
      selectedIndex: nextIndex,
      selectedId: items[nextIndex]?.id,
    },
  }
}

/** Move the picker highlight directly to an index. */
export function setSessionPickerIndex(state: TuiState, index: number): TuiState {
  if (state.mode !== 'session-picker' || state.picker === undefined) return state
  const { items } = state.picker
  if (items.length === 0) return state
  const nextIndex = Math.max(0, Math.min(Math.trunc(index), items.length - 1))
  return {
    ...state,
    picker: {
      ...state.picker,
      selectedIndex: nextIndex,
      selectedId: items[nextIndex]?.id,
    },
  }
}

export function closeSessionPicker(state: TuiState): TuiState {
  const { picker: _picker, ...rest } = state
  return { ...rest, mode: 'chat' }
}

export type SessionPickerExit = 'select' | 'new' | 'cancel'

export interface SessionPickerResolution {
  readonly state: TuiState
  readonly selectedId?: string
}

/** Close the picker and report the selected topic for Enter actions. */
export function resolveSessionPicker(
  state: TuiState,
  exit: SessionPickerExit,
): SessionPickerResolution {
  const selectedId =
    exit === 'select' ? state.picker?.items[state.picker.selectedIndex]?.id : undefined
  return {
    state: closeSessionPicker(state),
    ...(selectedId === undefined ? {} : { selectedId }),
  }
}

function push(state: TuiState, item: TranscriptItem): TuiState {
  return { ...state, items: append(state.items, item) }
}

function append(
  items: readonly TranscriptItem[],
  item: TranscriptItem,
): readonly TranscriptItem[] {
  return [...items, item]
}

function findToolIndex(
  items: readonly TranscriptItem[],
  callId: string,
): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.kind === 'tool' && item.callId === callId) return index
  }
  return -1
}

/** Viewport position for the scrollable transcript. */
export interface ScrollState {
  /** First visible transcript line, counted from the top of the full buffer. */
  readonly offset: number
  /** True while the viewport should follow new content at the bottom. */
  readonly follow: boolean
}

export function createScrollState(): ScrollState {
  return { offset: 0, follow: true }
}

/** Reconcile with a new max offset after content changes or a resize. */
export function syncScroll(
  state: ScrollState,
  maxOffset: number,
): ScrollState {
  const max = Math.max(0, maxOffset)
  if (state.follow) return { offset: max, follow: true }
  const offset = Math.max(0, Math.min(state.offset, max))
  return { offset, follow: offset >= max }
}

/** Move by a page (positive = down) while preserving the buffer. */
export function scrollPage(
  state: ScrollState,
  delta: number,
  maxOffset: number,
): ScrollState {
  const max = Math.max(0, maxOffset)
  const offset = Math.max(0, Math.min(state.offset + delta, max))
  return { offset, follow: offset >= max }
}

export function scrollToTop(maxOffset: number): ScrollState {
  return { offset: 0, follow: maxOffset <= 0 }
}

export function scrollToBottom(maxOffset: number): ScrollState {
  return { offset: Math.max(0, maxOffset), follow: true }
}
