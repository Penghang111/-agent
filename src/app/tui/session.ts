/**
 * Topic/session persistence for the TUI.
 *
 * One topic = one JSON file under `.sessions/`. The file keeps the UI transcript
 * items (`messages`) and, when available, the durable core Session events, so a
 * switched/restarted topic can rebuild both the display and the model context.
 */

import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { SessionEvent } from '../../core/session/types'
import type { TranscriptItem } from './state'

export type ChatItem = TranscriptItem

export interface ChatSession {
  readonly id: string
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly messages: readonly ChatItem[]
  /** Durable core events used to seed the runtime after a switch/restart. */
  readonly events?: readonly SessionEvent[]
}

export interface SessionMeta {
  readonly id: string
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly messageCount: number
}

export interface SessionManagerOptions {
  /** Defaults to `/root/agent-harness/.sessions`; tests inject a temp root. */
  readonly rootDir?: string
}

export const DEFAULT_SESSIONS_ROOT = '/root/agent-harness/.sessions'
export const SESSION_TITLE_LIMIT = 24

interface SessionPatch {
  readonly messages?: readonly ChatItem[]
  readonly events?: readonly SessionEvent[]
  readonly title?: string
}

/** Topic store with atomic writes and per-operation error collection. */
export class SessionManager {
  readonly rootDir: string
  private currentSession: ChatSession | undefined
  private errors: string[] = []

  constructor(options: SessionManagerOptions = {}) {
    this.rootDir = options.rootDir ?? DEFAULT_SESSIONS_ROOT
  }

  get current(): ChatSession | undefined {
    return this.currentSession
  }

  lastErrors(): readonly string[] {
    return [...this.errors]
  }

  /** Create, persist and select a new empty topic. */
  create(title?: string): ChatSession {
    this.ensureRoot()
    const fallback = `话题 ${this.list().length + 1}`
    const session: ChatSession = {
      id: this.newId(),
      title: title === undefined ? fallback : deriveTitle(title, fallback),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      events: [],
    }
    this.write(session)
    this.currentSession = session
    return session
  }

  /** Persist the current topic (updatedAt refreshed). */
  saveCurrent(): ChatSession | undefined {
    if (this.currentSession === undefined) return undefined
    const next: ChatSession = { ...this.currentSession, updatedAt: Date.now() }
    this.write(next)
    this.currentSession = next
    return next
  }

  /** Update the current topic fields and persist it. */
  updateCurrent(patch: SessionPatch): ChatSession {
    if (this.currentSession === undefined) {
      throw new Error('no current session to update')
    }
    const next: ChatSession = {
      ...this.currentSession,
      ...(patch.title === undefined
        ? {}
        : { title: deriveTitle(patch.title, this.currentSession.title) }),
      ...(patch.messages === undefined ? {} : { messages: patch.messages }),
      ...(patch.events === undefined ? {} : { events: patch.events }),
      updatedAt: Date.now(),
    }
    this.write(next)
    this.currentSession = next
    return next
  }

  /** Set the title from the first user input if it is still the default. */
  setTitleFromInput(text: string): ChatSession | undefined {
    if (this.currentSession === undefined) return undefined
    if (!/^话题 \d+$/.test(this.currentSession.title)) {
      return this.currentSession
    }
    return this.updateCurrent({
      title: deriveTitle(text, this.currentSession.title),
    })
  }

  /** Scan topic files and return metadata, newest first. */
  list(): SessionMeta[] {
    this.errors = []
    if (!existsSync(this.rootDir)) return []
    const metas: SessionMeta[] = []
    for (const name of readdirSync(this.rootDir)) {
      if (!name.endsWith('.json')) continue
      const path = join(this.rootDir, name)
      try {
        const payload: unknown = JSON.parse(readFileSync(path, 'utf8'))
        if (!isRecord(payload)) throw new Error('not an object')
        const meta = validateMeta(payload, name)
        metas.push(meta)
      } catch (error) {
        this.errors.push(`${name}: ${errorMessage(error)}`)
      }
    }
    return metas.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Load a topic by id and make it current. */
  load(id: string): ChatSession {
    this.ensureRoot()
    const session = this.read(id)
    this.currentSession = session
    return session
  }

  /** Save the current topic, then load another one. */
  switch(id: string): ChatSession {
    this.saveCurrent()
    return this.load(id)
  }

  /** Save the current topic and clear the selection. */
  close(): void {
    this.saveCurrent()
    this.currentSession = undefined
  }

  /** Delete a topic; clears it from the current slot if needed. */
  delete(id: string): void {
    const path = this.pathFor(id)
    try {
      rmSync(path, { force: true })
      if (this.currentSession?.id === id) this.currentSession = undefined
    } catch (error) {
      throw new Error(`cannot delete session "${id}": ${errorMessage(error)}`)
    }
  }

  private read(id: string): ChatSession {
    const path = this.pathFor(id)
    let payload: unknown
    try {
      payload = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      throw new Error(`cannot load session "${id}": ${errorMessage(error)}`)
    }
    if (!isRecord(payload)) {
      throw new Error(`cannot load session "${id}": expected an object`)
    }
    const messages = payload['messages']
    if (!Array.isArray(messages)) {
      throw new Error(`cannot load session "${id}": messages must be an array`)
    }
    const events = payload['events']
    if (events !== undefined && !Array.isArray(events)) {
      throw new Error(`cannot load session "${id}": events must be an array`)
    }
    const meta = validateMeta(payload, `${id}.json`)
    return {
      id: meta.id,
      title: meta.title,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      messages: messages as readonly ChatItem[],
      ...(events === undefined
        ? {}
        : { events: events as readonly SessionEvent[] }),
    }
  }

  private write(session: ChatSession): void {
    this.ensureRoot()
    const path = this.pathFor(session.id)
    const tmp = join(
      this.rootDir,
      `.${session.id}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`,
    )
    try {
      writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf8')
      renameSync(tmp, path)
    } catch (error) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // Ignore cleanup failure; the original error is more useful.
      }
      throw new Error(`cannot save session "${session.id}": ${errorMessage(error)}`)
    }
  }

  private pathFor(id: string): string {
    if (!/^[A-Za-z0-9-]+$/.test(id)) {
      throw new Error(`invalid session id: ${id}`)
    }
    return join(this.rootDir, `${id}.json`)
  }

  private ensureRoot(): void {
    mkdirSync(this.rootDir, { recursive: true })
  }

  private newId(): string {
    for (;;) {
      const id = sessionId(new Date())
      if (!existsSync(this.pathFor(id))) return id
    }
  }
}

/** Derive a title from text, capped at 24 Unicode code points. */
export function deriveTitle(text: string, fallback: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return fallback
  const title = Array.from(trimmed).slice(0, SESSION_TITLE_LIMIT).join('').trim()
  return title.length === 0 ? fallback : title
}

function sessionId(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
  ].join('')
  const time = [
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('')
  return `${date}-${time}-${randomBytes(2).toString('hex')}`
}

function validateMeta(value: Record<string, unknown>, file: string): SessionMeta {
  const id = value['id']
  const title = value['title']
  const createdAt = value['createdAt']
  const updatedAt = value['updatedAt']
  const messages = value['messages']
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`${file}: missing id`)
  }
  if (typeof title !== 'string') throw new Error(`${file}: missing title`)
  if (typeof createdAt !== 'number' || typeof updatedAt !== 'number') {
    throw new Error(`${file}: missing timestamps`)
  }
  if (!Array.isArray(messages)) throw new Error(`${file}: missing messages`)
  return {
    id,
    title,
    createdAt,
    updatedAt,
    messageCount: messages.length,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
