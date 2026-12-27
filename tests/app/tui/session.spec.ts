/**
 * Offline topic store tests. All files live under a temporary root; the real
 * project `.sessions/` directory is never touched.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { SessionEvent } from '../../../src/core/session/types'
import type { TranscriptItem } from '../../../src/app/tui/state'
import { SessionManager, deriveTitle } from '../../../src/app/tui/session'

const user = (text: string, id = 'u1'): TranscriptItem => ({
  kind: 'user',
  id,
  text,
})

const EVENTS: readonly SessionEvent[] = [
  { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
  {
    type: 'turn/end',
    seq: 1,
    time: 2,
    data: { turn: 1, reason: { kind: 'completed' } },
  },
]

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

void test('create/save/list sorts by updatedAt and reports message counts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-store-'))
  try {
    const manager = new SessionManager({ rootDir: root })
    const first = manager.create('第一个')
    manager.updateCurrent({ messages: [user('hello')], events: EVENTS })
    await delay(5)
    const second = manager.create('第二个')
    manager.updateCurrent({ messages: [user('a', 'u2'), user('b', 'u3')] })

    assert.equal(first.id.includes('-'), true)
    assert.equal(second.title, '第二个')
    const metas = manager.list()
    assert.deepEqual(metas.map((meta) => meta.id), [second.id, first.id])
    assert.equal(metas[0]?.messageCount, 2)
    assert.equal(metas[1]?.messageCount, 1)

    const loaded = manager.load(first.id)
    assert.equal(loaded.messages.length, 1)
    assert.deepEqual(loaded.events, EVENTS)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('switch saves the current topic and restores messages/events', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-store-'))
  try {
    const manager = new SessionManager({ rootDir: root })
    const first = manager.create('one')
    manager.updateCurrent({ messages: [user('first')], events: EVENTS })
    const second = manager.create('two')
    manager.updateCurrent({ messages: [user('second', 'u2')] })

    const restored = manager.switch(first.id)
    assert.equal(restored.title, 'one')
    const restoredMessage = restored.messages[0]
    assert.ok(restoredMessage?.kind === 'user')
    assert.equal(restoredMessage.text, 'first')
    assert.deepEqual(restored.events, EVENTS)

    const back = manager.switch(second.id)
    assert.equal(back.title, 'two')
    const backMessage = back.messages[0]
    assert.ok(backMessage?.kind === 'user')
    assert.equal(backMessage.text, 'second')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('close saves the topic and a new manager can reload it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-store-'))
  try {
    const manager = new SessionManager({ rootDir: root })
    const topic = manager.create('persisted')
    manager.updateCurrent({ messages: [user('remember me')], events: EVENTS })
    manager.close()
    assert.equal(manager.current, undefined)

    const restarted = new SessionManager({ rootDir: root })
    const metas = restarted.list()
    assert.equal(metas.length, 1)
    const loaded = restarted.load(topic.id)
    const loadedMessage = loaded.messages[0]
    assert.ok(loadedMessage?.kind === 'user')
    assert.equal(loadedMessage.text, 'remember me')
    assert.deepEqual(loaded.events, EVENTS)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('titles default to 话题 N and first input is capped at 24 chars', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-store-'))
  try {
    const manager = new SessionManager({ rootDir: root })
    const first = manager.create()
    assert.equal(first.title, '话题 1')
    const long = '噜'.repeat(30)
    const titled = manager.setTitleFromInput(long)
    assert.equal(titled?.title, '噜'.repeat(24))
    assert.equal(deriveTitle('  abc  ', 'x'), 'abc')
    assert.equal(deriveTitle('   ', 'fallback'), 'fallback')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('bad JSON is reported/skipped and writes leave only atomic JSON files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-store-'))
  try {
    await writeFile(join(root, 'bad.json'), '{not json', 'utf8')
    const manager = new SessionManager({ rootDir: root })
    const metas = manager.list()
    assert.equal(metas.length, 0)
    assert.equal(manager.lastErrors().length, 1)
    assert.throws(() => manager.load('bad'), /cannot load session "bad"/)

    const topic = manager.create('atomic')
    manager.updateCurrent({ messages: [user('x')] })
    const files = await readdir(root)
    assert.equal(files.some((name) => name.endsWith('.tmp')), false)
    const raw = JSON.parse(
      await readFile(join(root, `${topic.id}.json`), 'utf8'),
    ) as { messages: unknown }
    assert.equal(Array.isArray(raw.messages), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
