/**
 * Offline session-picker tests: pure state transitions, rendering and editor
 * keys. No network; session switching uses a temporary store.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { TranscriptItem } from '../../../src/app/tui/state'
import {
  closeSessionPicker,
  createInitialState,
  moveSessionPicker,
  openSessionPicker,
  resolveSessionPicker,
} from '../../../src/app/tui/state'
import { SessionManager } from '../../../src/app/tui/session'
import { createTheme, stripAnsi } from '../../../src/app/tui/theme'
import { renderFrame } from '../../../src/app/tui/view'
import { TuiEditor } from '../../../src/app/tui/editor'

const META = {
  provider: 'scripted',
  model: 'scripted-chat',
  traceSuffix: 'test',
  topicTitle: 'current',
}

const ITEMS = [
  { id: 'a', title: 'Alpha', messageCount: 2, updatedAt: 1000 },
  { id: 'b', title: 'Beta', messageCount: 5, updatedAt: 2000 },
  { id: 'c', title: 'Gamma', messageCount: 1, updatedAt: 3000 },
]

void test('picker state clamps movement and resolves select/cancel/new', () => {
  let state = createInitialState(META)
  state = openSessionPicker(state, ITEMS, 'b')
  assert.equal(state.mode, 'session-picker')
  assert.equal(state.picker?.selectedIndex, 1)
  assert.equal(state.picker?.selectedId, 'b')

  state = moveSessionPicker(state, -1)
  assert.equal(state.picker?.selectedId, 'a')
  state = moveSessionPicker(state, -1)
  assert.equal(state.picker?.selectedId, 'a', 'top is clamped')
  state = moveSessionPicker(state, 99)
  assert.equal(state.picker?.selectedId, 'c', 'bottom is clamped')

  const selected = resolveSessionPicker(state, 'select')
  assert.equal(selected.state.mode, 'chat')
  assert.equal(selected.selectedId, 'c')
  assert.equal(selected.state.picker, undefined)

  const cancelled = resolveSessionPicker(
    openSessionPicker(state, ITEMS, 'a'),
    'cancel',
  )
  assert.equal(cancelled.state.mode, 'chat')
  assert.equal(cancelled.selectedId, undefined)

  const created = resolveSessionPicker(
    openSessionPicker(state, ITEMS, 'a'),
    'new',
  )
  assert.equal(created.state.mode, 'chat')
  assert.equal(created.selectedId, undefined)
  assert.equal(closeSessionPicker(state).mode, 'chat')
})

void test('picker Enter path switches topics and keeps full history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'picker-test-'))
  try {
    const manager = new SessionManager({ rootDir: root })
    const alpha = manager.create('Alpha')
    manager.updateCurrent({ messages: [{ kind: 'user', id: 'u1', text: 'old question' }] })
    manager.create('Beta')

    const items = manager.list()
    let state = openSessionPicker(createInitialState(META), items, 'Beta')
    const alphaIndex = items.findIndex((item) => item.id === alpha.id)
    state = moveSessionPicker(state, alphaIndex - (state.picker?.selectedIndex ?? 0))
    const resolution = resolveSessionPicker(state, 'select')
    assert.equal(resolution.state.mode, 'chat')
    assert.equal(resolution.selectedId, alpha.id)
    const restored = manager.switch(alpha.id)
    assert.equal(restored.title, 'Alpha')
    assert.equal(restored.messages[0]?.kind, 'user')

    const afterNew = resolveSessionPicker(
      openSessionPicker(createInitialState(META), manager.list(), alpha.id),
      'new',
    )
    assert.equal(afterNew.state.mode, 'chat')
    const created = manager.create()
    assert.equal(manager.current?.id, created.id)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('picker view lists all topics with a selected marker and history renders fully', () => {
  const theme = createTheme({ TERM: 'xterm-256color' })
  const picker = openSessionPicker(createInitialState(META), ITEMS, 'b')
  const pickerFrame = renderFrame(
    picker,
    { text: '', cursor: 0 },
    theme,
    { width: 100, maxTranscriptLines: 20 },
  )
  const pickerPlain = stripAnsi(pickerFrame.lines.join('\n'))
  assert.match(pickerPlain, /历史会话/)
  assert.match(pickerPlain, /Alpha/)
  assert.match(pickerPlain, /Beta/)
  assert.match(pickerPlain, /Gamma/)
  assert.match(pickerPlain, /› Beta/)
  assert.match(pickerPlain, /↑↓ 选择  Enter 进入  N 新建  Esc 返回/)

  const items: TranscriptItem[] = [
    { kind: 'user', id: 'u1', text: 'old question' },
    { kind: 'assistant', id: 'a1', text: 'old answer', streaming: false },
    {
      kind: 'tool',
      id: 't1',
      callId: 'call_1',
      name: 'websearch',
      arguments: '{"query":"TypeScript"}',
      status: 'success',
      summary: 'ok',
    },
  ]
  const chat = { ...createInitialState(META), items }
  const chatPlain = stripAnsi(
    renderFrame(chat, { text: '', cursor: 0 }, theme, { width: 100 }).lines.join('\n'),
  )
  assert.match(chatPlain, /old question/)
  assert.match(chatPlain, /old answer/)
  assert.match(chatPlain, /• websearch\(\{"query":"TypeScript"\}\)/)
  assert.match(chatPlain, /✓ tool\/result/)
})

void test('editor opens picker with Tab and maps picker keys', async () => {
  const actions: string[] = []
  const editor = new TuiEditor({
    handlers: {
      onSubmit: () => undefined,
      onCancel: () => undefined,
      onExit: () => undefined,
      onOpenPicker: () => actions.push('open'),
      onPickerMove: (delta) => actions.push(`move:${delta}`),
      onPickerSelect: () => actions.push('select'),
      onPickerCancel: () => actions.push('cancel'),
      onPickerNew: () => actions.push('new'),
      onPickerSelectIndex: (index) => actions.push(`index:${index}`),
    },
  })

  editor.handleInput('\t')
  editor.setPickerMode(true)
  editor.handleInput('\x1b[B')
  editor.handleInput('\x1b[A')
  editor.handleInput('\r')
  editor.handleInput('n')
  editor.handleInput('3')
  editor.handleInput('\x1b')
  await new Promise((resolve) => setTimeout(resolve, 50))

  assert.deepEqual(actions, [
    'open',
    'move:1',
    'move:-1',
    'select',
    'new',
    'index:2',
    'cancel',
  ])
})
