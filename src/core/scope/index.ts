/**
 * Scope registry exports.
 *
 * The official harness builds scopes on Cordis; this compact version keeps the
 * same ownership idea with plain values and returns immutable snapshots.
 */

import { createId } from '../../utils'
import type { JsonRecord } from '../../utils'
import type { CreateScopeOptions, Scope, ScopeManager } from './types'

export * from './types'

function freezeScope(scope: Scope): Scope {
  return Object.freeze({
    ...scope,
    metadata: Object.freeze({ ...scope.metadata }),
  })
}

/** Mint one detached scope value. */
export function createScope(
  name: string,
  options: CreateScopeOptions = {},
): Scope {
  return freezeScope({
    id: options.id ?? createId('scope'),
    name,
    ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
    metadata: Object.freeze({ ...(options.metadata ?? {}) }),
    createdAt: Date.now(),
  })
}

/** Create an in-memory scope manager with parent-chain lookup. */
export function createScopeManager(): ScopeManager {
  const scopes = new Map<string, Scope>()

  return {
    create(name, options = {}) {
      if (options.parentId !== undefined && !scopes.has(options.parentId)) {
        throw new Error(`Parent scope "${options.parentId}" does not exist`)
      }
      const scope = createScope(name, options)
      scopes.set(scope.id, scope)
      return scope
    },
    get(id) {
      return scopes.get(id)
    },
    list() {
      return [...scopes.values()]
    },
    chain(id) {
      const chain: Scope[] = []
      const seen = new Set<string>()
      let cursor = scopes.get(id)
      while (cursor !== undefined) {
        if (seen.has(cursor.id)) throw new Error('Scope parent chain contains a cycle')
        seen.add(cursor.id)
        chain.push(cursor)
        cursor = cursor.parentId === undefined ? undefined : scopes.get(cursor.parentId)
      }
      return chain
    },
    dispose(id) {
      const hasChildren = [...scopes.values()].some((scope) => scope.parentId === id)
      if (hasChildren) throw new Error(`Scope "${id}" still has child scopes`)
      return scopes.delete(id)
    },
  }
}

/** Read metadata without exposing the frozen record's identity. */
export function scopeMetadata(scope: Scope): Readonly<JsonRecord> {
  return scope.metadata
}
