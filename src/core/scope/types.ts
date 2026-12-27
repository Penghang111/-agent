/**
 * Scope identities and registry contracts.
 *
 * A scope is an opaque ownership boundary. Tools and sessions receive it so
 * future multi-agent code can decide which registrations an event may reach.
 */

import type { JsonRecord } from '../../utils'

/** Stable identity plus descriptive metadata for an ownership scope. */
export interface Scope {
  readonly id: string
  readonly name: string
  /** Parent scope for future nested-agent routing. */
  readonly parentId?: string
  readonly metadata: Readonly<JsonRecord>
  readonly createdAt: number
}

/** Options for minting a scope. */
export interface CreateScopeOptions {
  readonly id?: string
  readonly parentId?: string
  readonly metadata?: JsonRecord
}

/** In-memory scope registry. */
export interface ScopeManager {
  create(name: string, options?: CreateScopeOptions): Scope
  get(id: string): Scope | undefined
  list(): readonly Scope[]
  chain(id: string): readonly Scope[]
  dispose(id: string): boolean
}

/** Narrow an unknown value to a scope. */
export function isScope(value: unknown): value is Scope {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<Scope>
  return typeof candidate.id === 'string' && typeof candidate.name === 'string'
}
