/**
 * Editor tests: multiline Shift+Enter, submit, history and cancel/exit keys.
 * No TTY or raw mode is needed; handleInput() is the pure key entry point.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MOUSE_DISABLE,
  MOUSE_ENABLE,
  TuiEditor,
} from '../app/tui/editor'

void test('editor supports Shift+Enter, submit and arrow history', () => {
  const submitted: string[] = []
  const editor = new TuiEditor({
    handlers: {
      onSubmit: (text) => submitted.push(text),
      onCancel: () => undefined,
      onExit: () => undefined,
    },
  })

  editor.handleInput('hello')
  editor.handleInput('\x1b[13;2u')
  editor.handleInput('world')
  assert.equal(editor.getText(), 'hello\nworld')

  editor.handleInput('\r')
  assert.deepEqual(submitted, ['hello\nworld'])
  assert.equal(editor.getText(), '')

  editor.handleInput('\x1b[A')
  assert.equal(editor.getText(), 'hello\nworld')
  editor.handleInput('\x1b[B')
  assert.equal(editor.getText(), '')
})

void test('editor maps PageUp/PageDown/Home/End to scroll actions', () => {
  const actions: string[] = []
  const editor = new TuiEditor({
    handlers: {
      onSubmit: () => undefined,
      onCancel: () => undefined,
      onExit: () => undefined,
      onScroll: (action) => actions.push(action),
    },
  })

  editor.handleInput('\x1b[5~')
  editor.handleInput('\x1b[6~')
  editor.handleInput('\x1b[H')
  editor.handleInput('\x1b[F')

  assert.deepEqual(actions, ['page-up', 'page-down', 'top', 'bottom'])
  assert.equal(editor.getText(), '')
})

void test('editor maps wheel, Ctrl+wheel and Shift/Ctrl arrows to lines', () => {
  const actions: string[] = []
  const editor = new TuiEditor({
    handlers: {
      onSubmit: () => undefined,
      onCancel: () => undefined,
      onExit: () => undefined,
      onScroll: (action) => actions.push(action),
    },
  })

  editor.handleInput('\x1b[<64;10;5M') // wheel up
  editor.handleInput('\x1b[<65;10;5M') // wheel down
  editor.handleInput('\x1b[<80;10;5M') // Ctrl+wheel up
  editor.handleInput('\x1b[<81;10;5M') // Ctrl+wheel down
  editor.handleInput('\x1b[1;2A') // Shift+Up
  editor.handleInput('\x1b[1;2B') // Shift+Down
  editor.handleInput('\x1b[1;5A') // Ctrl+Up

  assert.deepEqual(actions, [
    'line-up',
    'line-down',
    'line-up',
    'line-down',
    'line-up',
    'line-down',
    'line-up',
  ])

  editor.setBusy(true)
  editor.handleInput('\x1b[<64;10;5M')
  assert.equal(actions.at(-1), 'line-up', 'wheel still works while streaming')
})

void test('editor enables mouse tracking and restores it on stop', () => {
  const writes: string[] = []
  const input = {
    setRawMode: () => undefined,
    resume: () => undefined,
    pause: () => undefined,
    on: () => undefined,
    off: () => undefined,
  } as unknown as NodeJS.ReadStream
  const output = {
    write: (chunk: string) => {
      writes.push(chunk)
      return true
    },
  } as unknown as NodeJS.WriteStream

  const editor = new TuiEditor({
    input,
    output,
    handlers: {
      onSubmit: () => undefined,
      onCancel: () => undefined,
      onExit: () => undefined,
    },
  })

  editor.start()
  assert.equal(writes.includes(MOUSE_ENABLE), true)
  editor.stop()
  assert.equal(writes.includes(MOUSE_DISABLE), true)
})

void test('editor ignores blank submit and wires Ctrl+C / Ctrl+D', () => {
  const events: string[] = []
  const editor = new TuiEditor({
    handlers: {
      onSubmit: (text) => events.push(`submit:${text}`),
      onCancel: () => events.push('cancel'),
      onExit: () => events.push('exit'),
    },
  })

  editor.handleInput('\r')
  assert.deepEqual(events, [])

  editor.handleInput('\x03')
  editor.handleInput('\x04')
  assert.deepEqual(events, ['cancel', 'exit'])
})
