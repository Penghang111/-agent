/**
 * The durable Session event vocabulary.
 *
 * Keeping the list in one place lets replayers validate old logs before
 * applying projections or repair logic.
 */

import type {
  SessionEventType,
  SurfaceEventType,
} from './types'

/** All event names understood by this runtime. */
export const KNOWN_SESSION_EVENT_TYPES = [
  'turn/start',
  'turn/end',
  'step/start',
  'step/end',
  'system/message',
  'user/message',
  'assistant/message',
  'tool/call',
  'tool/result',
  'request/header',
  'session/end-seed',
] as const satisfies readonly SessionEventType[]

/** Runtime/type-level narrowing helper. */
export type KnownSessionEventType = (typeof KNOWN_SESSION_EVENT_TYPES)[number]

/** Human-readable metadata for docs, diagnostics and future migrations. */
export interface SessionEventTypeDescriptor {
  readonly type: SessionEventType
  readonly category: 'turn' | 'step' | 'message' | 'tool' | 'header' | 'seed'
  readonly messageEvent: boolean
  readonly description: string
}

/** Complete descriptor table, checked for exhaustiveness by TypeScript. */
export const SESSION_EVENT_TYPE_DESCRIPTORS: Readonly<
  Record<SessionEventType, SessionEventTypeDescriptor>
> = Object.freeze({
  'turn/start': {
    type: 'turn/start',
    category: 'turn',
    messageEvent: false,
    description: 'A turn claimed input and started.',
  },
  'turn/end': {
    type: 'turn/end',
    category: 'turn',
    messageEvent: false,
    description: 'A turn closed with a structured reason.',
  },
  'step/start': {
    type: 'step/start',
    category: 'step',
    messageEvent: false,
    description: 'One model request/tool batch started.',
  },
  'step/end': {
    type: 'step/end',
    category: 'step',
    messageEvent: false,
    description: 'One model request/tool batch finished.',
  },
  'system/message': {
    type: 'system/message',
    category: 'message',
    messageEvent: true,
    description: 'A system prompt snapshot.',
  },
  'user/message': {
    type: 'user/message',
    category: 'message',
    messageEvent: true,
    description: 'A user, steer or injected input.',
  },
  'assistant/message': {
    type: 'assistant/message',
    category: 'message',
    messageEvent: true,
    description: 'One assembled assistant response.',
  },
  'tool/call': {
    type: 'tool/call',
    category: 'tool',
    messageEvent: false,
    description: 'A tool invocation requested by the assistant.',
  },
  'tool/result': {
    type: 'tool/result',
    category: 'tool',
    messageEvent: true,
    description: 'A tool outcome projected back to the model.',
  },
  'request/header': {
    type: 'request/header',
    category: 'header',
    messageEvent: false,
    description: 'Provider/model/tool settings for subsequent requests.',
  },
  'session/end-seed': {
    type: 'session/end-seed',
    category: 'seed',
    messageEvent: false,
    description: 'Marks a copied prefix as inherited seed history.',
  },
})

/** Registry facade for migrations/tests. */
export interface SessionEventTypeRegistry {
  has(type: string): boolean
  describe(type: SessionEventType): SessionEventTypeDescriptor
  list(): readonly SessionEventTypeDescriptor[]
  messageTypes(): readonly SurfaceEventType[]
}

/** Type guard over an arbitrary string. */
export function isKnownSessionEventType(type: string): type is SessionEventType {
  return Object.prototype.hasOwnProperty.call(SESSION_EVENT_TYPE_DESCRIPTORS, type)
}

/** Backwards-compatible shorter alias. */
export function isKnownEventType(type: string): type is SessionEventType {
  return isKnownSessionEventType(type)
}

/** Build a read-only vocabulary registry. */
export function createEventTypeRegistry(): SessionEventTypeRegistry {
  const list = KNOWN_SESSION_EVENT_TYPES.map((type) => SESSION_EVENT_TYPE_DESCRIPTORS[type])
  return {
    has: isKnownSessionEventType,
    describe(type) {
      if (!isKnownSessionEventType(type)) throw new Error(`Unknown session event type "${type}"`)
      return SESSION_EVENT_TYPE_DESCRIPTORS[type]
    },
    list: () => list,
    messageTypes: () =>
      list.filter((entry) => entry.messageEvent).map((entry) => entry.type as SurfaceEventType),
  }
}
