/**
 * Terminal input editor.
 *
 * Node readline's own line editor is not reused: raw mode keys are decoded here
 * so the TUI owns multiline input, cursor state and history. It still relies on
 * the terminal for display; `tui/index.ts` positions the cursor after redraws.
 */

import { StringDecoder } from 'node:string_decoder'

export interface EditorHandlers {
  onSubmit(text: string): void
  onCancel(): void
  onExit(): void
  onChange?(): void
  onOpenPicker?(): void
  onPickerMove?(delta: number): void
  onPickerSelect?(): void
  onPickerCancel?(): void
  onPickerNew?(): void
  onPickerSelectIndex?(index: number): void
  onScroll?(
    action:
      | 'line-up'
      | 'line-down'
      | 'page-up'
      | 'page-down'
      | 'top'
      | 'bottom',
  ): void
}

export interface EditorOptions {
  readonly handlers: EditorHandlers
  readonly input?: NodeJS.ReadStream
  readonly output?: NodeJS.WriteStream
}

const SHIFT_ENTER = [
  '\x1b[13;2u',
  '\x1b[13;2~',
  '\x1b[27;2;13~',
  '\x1b[27;2;13u',
]

/** SGR 1006 + basic mouse tracking; disabled again on editor.stop(). */
export const MOUSE_ENABLE = '\x1b[?1000h\x1b[?1006h'
export const MOUSE_DISABLE = '\x1b[?1000l\x1b[?1006l'

const LINE_UP = ['\x1b[1;2A', '\x1b[1;5A']
const LINE_DOWN = ['\x1b[1;2B', '\x1b[1;5B']

const KNOWN_SEQUENCES = [
  ...SHIFT_ENTER,
  ...LINE_UP,
  ...LINE_DOWN,
  '\x1b[A',
  '\x1b[B',
  '\x1b[C',
  '\x1b[D',
  '\x1b[H',
  '\x1b[F',
  '\x1b[1~',
  '\x1b[4~',
  '\x1b[3~',
  '\x1b[5~',
  '\x1b[6~',
]

function isScrollKey(sequence: string): boolean {
  return (
    LINE_UP.includes(sequence) ||
    LINE_DOWN.includes(sequence) ||
    sequence === '\x1b[5~' ||
    sequence === '\x1b[6~' ||
    sequence === '\x1b[H' ||
    sequence === '\x1b[1~' ||
    sequence === '\x1b[F' ||
    sequence === '\x1b[4~'
  )
}

export class TuiEditor {
  private readonly handlers: EditorHandlers
  private readonly input: NodeJS.ReadStream
  private readonly output: NodeJS.WriteStream
  private readonly decoder = new StringDecoder('utf8')

  private chars: string[] = []
  private cursor = 0
  private history: string[] = []
  private historyIndex = -1
  private draft = ''
  private busy = false
  private started = false
  private mouseEnabled = false
  private pickerMode = false
  private pending = ''
  private escapeTimer: NodeJS.Timeout | undefined

  constructor(options: EditorOptions) {
    this.handlers = options.handlers
    this.input = options.input ?? process.stdin
    this.output = options.output ?? process.stdout
  }

  /** Enter raw mode and start decoding keys. Throws if raw mode is unavailable. */
  start(): void {
    if (this.started) return
    if (typeof this.input.setRawMode !== 'function') {
      throw new Error('TUI requires a TTY with raw mode support')
    }
    try {
      this.input.setRawMode(true)
      this.input.resume()
      this.input.on('data', this.onData)
      this.output.write(MOUSE_ENABLE)
      this.mouseEnabled = true
      this.started = true
    } catch (error) {
      this.disableMouse()
      try {
        this.input.setRawMode(false)
      } catch {
        // Raw mode was never enabled; nothing to restore.
      }
      throw error
    }
  }

  /** Restore terminal input state, including mouse tracking. */
  stop(): void {
    if (!this.started) return
    this.started = false
    this.disableMouse()
    this.clearEscapeTimer()
    this.input.off('data', this.onData)
    if (typeof this.input.setRawMode === 'function') {
      this.input.setRawMode(false)
    }
    this.input.pause()
  }

  setBusy(value: boolean): void {
    this.busy = value
  }

  setPickerMode(value: boolean): void {
    this.pickerMode = value
    this.pending = ''
    this.clearEscapeTimer()
  }

  /** Replace the input text (used to restore a draft after the picker). */
  setInputText(value: string): void {
    this.setText(value)
  }

  getText(): string {
    return this.chars.join('')
  }

  getCursor(): number {
    return this.cursor
  }

  getHistory(): readonly string[] {
    return this.history
  }

  clear(): void {
    this.chars = []
    this.cursor = 0
    this.historyIndex = -1
    this.draft = ''
    this.handlers.onChange?.()
  }

  /** Feed a decoded key sequence. Exposed for offline editor tests. */
  handleInput(data: string): void {
    if (data.includes('\x03')) {
      this.pending = ''
      this.clearEscapeTimer()
      this.handlers.onCancel()
      return
    }

    this.clearEscapeTimer()
    this.pending += data

    while (this.pending.length > 0) {
      if (this.pending.startsWith('\x1b')) {
        const escape = this.consumeEscape()
        if (escape === 'incomplete') {
          this.scheduleEscape()
          return
        }
        if (escape !== undefined) {
          this.applyKey(escape)
          continue
        }
      }

      const codePoint = this.pending.codePointAt(0)
      if (codePoint === undefined) break
      const char = String.fromCodePoint(codePoint)
      this.pending = this.pending.slice(char.length)
      this.applyChar(char)
    }
  }

  getOutput(): NodeJS.WriteStream {
    return this.output
  }

  private readonly onData = (chunk: Buffer | string): void => {
    const data = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    if (data.length > 0) this.handleInput(data)
  }

  /** Returns the matched/consumed sequence, or undefined if not an escape. */
  private consumeEscape(): string | 'incomplete' | undefined {
    for (const sequence of KNOWN_SEQUENCES) {
      if (this.pending.startsWith(sequence)) {
        this.pending = this.pending.slice(sequence.length)
        return sequence
      }
    }

    if (this.pending.length === 1) return 'incomplete'
    if (KNOWN_SEQUENCES.some((sequence) => sequence.startsWith(this.pending))) {
      return 'incomplete'
    }

    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(this.pending)
    if (mouse !== null) {
      this.pending = this.pending.slice(mouse[0].length)
      this.handleMouse(
        Number(mouse[1]),
        Number(mouse[2]),
        Number(mouse[3]),
        mouse[4] === 'M',
      )
      return mouse[0]
    }
    if (/^\x1b\[<[0-9;]*$/.test(this.pending)) return 'incomplete'

    const csi = /^\x1b\[[0-9;]*[A-Za-z~]/.exec(this.pending)
    if (csi !== null) {
      this.pending = this.pending.slice(csi[0].length)
      return csi[0] // unknown but complete CSI; ignore in applyKey
    }

    if (/^\x1b\[[0-9;]*$/.test(this.pending)) return 'incomplete'

    // Malformed or lone ESC followed by something unknown: consume just ESC.
    this.pending = this.pending.slice(1)
    return undefined
  }

  private scheduleEscape(): void {
    this.clearEscapeTimer()
    this.escapeTimer = setTimeout(() => {
      this.escapeTimer = undefined
      if (this.pending === '\x1b') {
        this.pending = ''
        this.applyLoneEscape()
        return
      }
      // Flush an unfinished sequence as plain characters.
      const rest = this.pending
      this.pending = ''
      for (const char of rest) this.applyChar(char)
    }, 30)
    this.escapeTimer.unref()
  }

  private clearEscapeTimer(): void {
    if (this.escapeTimer !== undefined) {
      clearTimeout(this.escapeTimer)
      this.escapeTimer = undefined
    }
  }

  private disableMouse(): void {
    if (!this.mouseEnabled) return
    this.output.write(MOUSE_DISABLE)
    this.mouseEnabled = false
  }

  private handleMouse(
    button: number,
    _x: number,
    _y: number,
    press: boolean,
  ): void {
    if (!press || (button & 64) === 0) return
    const direction = button & 3
    if (direction === 0) this.handlers.onScroll?.('line-up')
    else if (direction === 1) this.handlers.onScroll?.('line-down')
  }

  private applyKey(sequence: string): void {
    if (this.pickerMode) {
      if (sequence === '\x1b[A') this.handlers.onPickerMove?.(-1)
      else if (sequence === '\x1b[B') this.handlers.onPickerMove?.(1)
      return
    }
    if (this.busy && !isScrollKey(sequence)) return

    if (SHIFT_ENTER.includes(sequence)) {
      this.insert('\n')
      return
    }

    switch (sequence) {
      case '\x1b[1;2A':
      case '\x1b[1;5A':
        this.handlers.onScroll?.('line-up')
        return
      case '\x1b[1;2B':
      case '\x1b[1;5B':
        this.handlers.onScroll?.('line-down')
        return
      case '\x1b[A':
        this.moveUp()
        return
      case '\x1b[B':
        this.moveDown()
        return
      case '\x1b[C':
        this.moveRight()
        return
      case '\x1b[D':
        this.moveLeft()
        return
      case '\x1b[5~':
        this.handlers.onScroll?.('page-up')
        return
      case '\x1b[6~':
        this.handlers.onScroll?.('page-down')
        return
      case '\x1b[H':
      case '\x1b[1~':
        this.handlers.onScroll?.('top')
        return
      case '\x1b[F':
      case '\x1b[4~':
        this.handlers.onScroll?.('bottom')
        return
      case '\x1b[3~':
        this.deleteForward()
        return
      default:
        return
    }
  }

  private applyChar(char: string): void {
    if (this.pickerMode) {
      if (char === '\r' || char === '\n') {
        this.handlers.onPickerSelect?.()
      } else if (char === 'n' || char === 'N') {
        this.handlers.onPickerNew?.()
      } else if (char >= '1' && char <= '9') {
        this.handlers.onPickerSelectIndex?.(Number(char) - 1)
      }
      return
    }
    if (this.busy) return
    switch (char) {
      case '\x03':
        this.handlers.onCancel()
        return
      case '\x04':
        this.handlers.onExit()
        return
      case '\r':
      case '\n':
        this.submit()
        return
      case '\x7f':
      case '\x08':
        this.backspace()
        return
      case '\x01': // Ctrl+A: line start (Home is now scroll-to-top)
        this.cursor = this.lineStart()
        this.changed()
        return
      case '\x05': // Ctrl+E: line end (End is now scroll-to-bottom)
        this.cursor = this.lineEnd()
        this.changed()
        return
      case '\t':
        this.handlers.onOpenPicker?.()
        return
      default:
        this.insert(char)
    }
  }

  private applyLoneEscape(): void {
    if (this.pickerMode) {
      this.handlers.onPickerCancel?.()
      return
    }
    if (this.chars.length > 0) {
      this.chars = []
      this.cursor = 0
      this.changed()
      return
    }
    this.handlers.onExit()
  }

  private submit(): void {
    const text = this.getText()
    if (text.trim().length === 0) return
    this.history.push(text)
    this.historyIndex = -1
    this.draft = ''
    this.chars = []
    this.cursor = 0
    this.handlers.onChange?.()
    this.handlers.onSubmit(text)
  }

  private insert(text: string): void {
    const insertChars = Array.from(text)
    this.chars.splice(this.cursor, 0, ...insertChars)
    this.cursor += insertChars.length
    this.changed()
  }

  private backspace(): void {
    if (this.cursor === 0) return
    this.chars.splice(this.cursor - 1, 1)
    this.cursor -= 1
    this.changed()
  }

  private deleteForward(): void {
    if (this.cursor >= this.chars.length) return
    this.chars.splice(this.cursor, 1)
    this.changed()
  }

  private moveLeft(): void {
    if (this.cursor > 0) {
      this.cursor -= 1
      this.changed()
    }
  }

  private moveRight(): void {
    if (this.cursor < this.chars.length) {
      this.cursor += 1
      this.changed()
    }
  }

  private moveUp(): void {
    const start = this.lineStart()
    if (start > 0) {
      this.cursor = this.lineStart(start - 1) + this.cursor - start
      this.cursor = Math.min(this.cursor, this.lineEnd(start - 1))
      this.changed()
      return
    }
    this.historyPrevious()
  }

  private moveDown(): void {
    const end = this.lineEnd()
    if (end < this.chars.length) {
      const start = this.lineStart()
      this.cursor = this.lineStart(end + 1) + this.cursor - start
      this.cursor = Math.min(this.cursor, this.lineEnd(end + 1))
      this.changed()
      return
    }
    this.historyNext()
  }

  private historyPrevious(): void {
    if (this.history.length === 0) return
    if (this.historyIndex === -1) {
      this.draft = this.getText()
      this.historyIndex = this.history.length - 1
    } else if (this.historyIndex > 0) {
      this.historyIndex -= 1
    } else {
      return
    }
    this.setText(this.history[this.historyIndex] ?? '')
  }

  private historyNext(): void {
    if (this.historyIndex === -1) return
    if (this.historyIndex < this.history.length - 1) {
      this.historyIndex += 1
      this.setText(this.history[this.historyIndex] ?? '')
      return
    }
    this.historyIndex = -1
    this.setText(this.draft)
  }

  private setText(value: string): void {
    this.chars = Array.from(value)
    this.cursor = this.chars.length
    this.changed()
  }

  private lineStart(from = this.cursor): number {
    const index = this.chars.lastIndexOf('\n', from - 1)
    return index === -1 ? 0 : index + 1
  }

  private lineEnd(from = this.cursor): number {
    const index = this.chars.indexOf('\n', from)
    return index === -1 ? this.chars.length : index
  }

  private changed(): void {
    this.handlers.onChange?.()
  }
}
