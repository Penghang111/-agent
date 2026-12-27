/**
 * TUI controller.
 *
 * Subscribes to durable session events plus the app-layer delta observer,
 * renders through `view.ts`, and keeps cancellation/exit semantics identical
 * to T1. Non-TTY input or raw-mode failure falls back to a plain text loop.
 */

import { basename } from 'node:path'
import { createInterface } from 'node:readline/promises'
import type { SessionEvent } from '../../core/session/types'
import type { AppRuntime } from '../runtime'
import { TuiEditor } from './editor'
import {
  addNotice,
  applyDelta,
  applySessionEvent,
  closeSessionPicker,
  createInitialState,
  createScrollState,
  markError,
  moveSessionPicker,
  openSessionPicker,
  resolveSessionPicker,
  scrollPage,
  scrollToBottom,
  scrollToTop,
  setBusy,
  setSessionPickerIndex,
  setTopicTitle,
  syncScroll,
} from './state'
import type { TuiState } from './state'
import { SessionManager } from './session'
import type { ChatSession } from './session'
import { createTheme, stripAnsi } from './theme'
import type { ThemeEnv } from './theme'
import { renderFrame, renderTranscript, wrapText } from './view'
import type { ViewFrame } from './view'

export interface TuiOptions {
  readonly input?: NodeJS.ReadStream
  readonly output?: NodeJS.WriteStream
  readonly env?: ThemeEnv
  /** Rebuild a runtime from stored core events for topic switching/restart. */
  readonly createRuntime?: (seed?: readonly SessionEvent[]) => AppRuntime
  /** Session storage root; default is /root/agent-harness/.sessions. */
  readonly sessionsDir?: string
}

/** Start the interactive TUI. Resolves after a clean Ctrl+D / /exit / Ctrl+C. */
export async function startTui(
  initialRuntime: AppRuntime,
  options: TuiOptions = {},
): Promise<void> {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout

  if (input.isTTY !== true || output.isTTY !== true) {
    return startPlain(initialRuntime, input, output)
  }
  let runtime = initialRuntime
  const sessions = new SessionManager({
    ...(options.sessionsDir === undefined ? {} : { rootDir: options.sessionsDir }),
  })

  const theme = createTheme(options.env ?? process.env)
  const traceSuffix = traceSuffixFromPath(runtime.tracePath)
  let state = createInitialState({
    provider: runtime.provider,
    model: runtime.model,
    traceSuffix,
  })
  let scroll = createScrollState()
  let lastFrame: ViewFrame | undefined
  let transcriptCache: readonly string[] | undefined
  let transcriptCacheWidth = -1
  let transcriptCacheState: TuiState | undefined

  let shuttingDown = false
  let editorBusy = false
  let offSession: (() => void) | undefined
  let offDelta: (() => void) | undefined
  let resolveDone: (() => void) | undefined

  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  const screen = new Screen(output)
  let editor: TuiEditor

  const terminalWidth = (): number =>
    Math.max(20, Math.min((output.columns ?? 80) - 1, 160))

  // T + input + 7 fixed frame lines must fit the terminal rows.
  const maxTranscriptLines = (inputLineCount: number): number =>
    Math.max(1, (output.rows ?? 24) - 7 - inputLineCount)

  const render = (): void => {
    if (shuttingDown) return
    const text = editor.getText()
    const cursor = editor.getCursor()
    const width = terminalWidth()
    const inputLineCount = Math.max(
      1,
      wrapText(text, Math.max(1, width - 6)).length,
    )
    if (
      transcriptCache === undefined ||
      transcriptCacheWidth !== width ||
      transcriptCacheState !== state
    ) {
      transcriptCache = renderTranscript(state, theme, width)
      transcriptCacheWidth = width
      transcriptCacheState = state
    }
    const frame = renderFrame(
      state,
      { text, cursor, disabled: state.busy || editorBusy },
      theme,
      {
        width,
        maxTranscriptLines: maxTranscriptLines(inputLineCount),
        scrollOffset: scroll.offset,
        follow: scroll.follow,
        transcript: transcriptCache,
      },
    )
    lastFrame = frame
    scroll = syncScroll(scroll, frame.maxScrollOffset)
    screen.render(frame, width, frame.inputCursorLine, frame.inputCursorColumn)
  }

  const handleScroll = (
    action:
      | 'line-up'
      | 'line-down'
      | 'page-up'
      | 'page-down'
      | 'top'
      | 'bottom',
  ): void => {
    if (shuttingDown) return
    const max = lastFrame?.maxScrollOffset ?? 0
    const page = Math.max(1, lastFrame?.viewportHeight ?? 1)
    if (action === 'line-up') scroll = scrollPage(scroll, -1, max)
    else if (action === 'line-down') scroll = scrollPage(scroll, 1, max)
    else if (action === 'page-up') scroll = scrollPage(scroll, -page, max)
    else if (action === 'page-down') scroll = scrollPage(scroll, page, max)
    else if (action === 'top') scroll = scrollToTop(max)
    else scroll = scrollToBottom(max)
    render()
  }

  const unlockEditor = (): void => {
    editorBusy = false
    editor.setBusy(false)
  }

  const persistCurrent = (): void => {
    const current = sessions.current
    if (current === undefined) return
    try {
      const saved = sessions.updateCurrent({
        messages: state.items.filter((item) => item.kind !== 'notice'),
        events: runtime.session.events,
      })
      if (saved.title !== state.topicTitle) {
        state = setTopicTitle(state, saved.title)
      }
    } catch (error) {
      state = addNotice(state, `保存话题失败：${errorMessage(error)}`)
    }
  }

  const hydrateState = (
    target: AppRuntime,
    stored: ChatSession | undefined,
  ): TuiState => {
    const meta = {
      provider: target.provider,
      model: target.model,
      traceSuffix,
      ...(stored === undefined ? {} : { topicTitle: stored.title }),
    }
    let next = createInitialState(meta)
    if (stored?.events !== undefined && stored.events.length > 0) {
      try {
        for (const event of stored.events) {
          next = applySessionEvent(next, event)
        }
      } catch {
        next = createInitialState(meta)
      }
    }
    if (next.items.length === 0 && (stored?.messages.length ?? 0) > 0) {
      next = { ...next, items: stored?.messages ?? [] }
    }
    return {
      ...next,
      busy: false,
      streaming: false,
      streamingText: '',
    }
  }

  const subscribeRuntime = (next: AppRuntime): void => {
    offSession?.()
    offDelta?.()
    runtime = next
    offSession = runtime.session.onEvent((event) => {
      if (shuttingDown) return
      state = applySessionEvent(state, event)
      if (event.type === 'turn/end') {
        unlockEditor()
        persistCurrent()
      }
      render()
    })
    offDelta = runtime.onDelta((delta) => {
      if (shuttingDown) return
      state = applyDelta(state, delta)
      render()
    })
  }

  const applyTopic = (stored: ChatSession | undefined): void => {
    let nextRuntime = runtime
    let warning: string | undefined
    if (options.createRuntime !== undefined) {
      try {
        nextRuntime = options.createRuntime(
          stored?.events !== undefined && stored.events.length > 0
            ? stored.events
            : undefined,
        )
      } catch (error) {
        warning = `载入话题失败：${errorMessage(error)}`
      }
    }
    runtime = nextRuntime
    state = hydrateState(nextRuntime, stored)
    scroll = createScrollState()
    transcriptCache = undefined
    transcriptCacheWidth = -1
    transcriptCacheState = undefined
    subscribeRuntime(nextRuntime)
    if (warning !== undefined) state = addNotice(state, warning)
    render()
  }

  const showNotice = (text: string): void => {
    state = addNotice(state, text)
    render()
  }

  const formatTime = (value: number): string =>
    new Date(value).toISOString().replace('T', ' ').slice(0, 19)

  let pickerDraft = ''

  const openPicker = (): void => {
    if (shuttingDown || state.busy || editorBusy) return
    if (state.mode === 'session-picker') return
    const items = sessions.list()
    pickerDraft = editor.getText()
    state = openSessionPicker(state, items, sessions.current?.id)
    editor.setPickerMode(true)
    editor.clear()
    render()
  }

  const cancelPicker = (): void => {
    if (state.mode !== 'session-picker') return
    state = closeSessionPicker(state)
    editor.setPickerMode(false)
    if (pickerDraft.length > 0) editor.setInputText(pickerDraft)
    pickerDraft = ''
    render()
  }

  const selectPicker = (): void => {
    if (state.mode !== 'session-picker') return
    persistCurrent()
    const resolution = resolveSessionPicker(state, 'select')
    state = resolution.state
    editor.setPickerMode(false)
    editor.clear()
    pickerDraft = ''
    if (resolution.selectedId === undefined) {
      render()
      return
    }
    try {
      const stored = sessions.switch(resolution.selectedId)
      applyTopic(stored)
    } catch (error) {
      showNotice(`切换话题失败：${errorMessage(error)}`)
    }
  }

  const newTopicFromPicker = (): void => {
    if (state.mode !== 'session-picker') return
    persistCurrent()
    state = resolveSessionPicker(state, 'new').state
    editor.setPickerMode(false)
    editor.clear()
    pickerDraft = ''
    try {
      const created = sessions.create()
      applyTopic(created)
    } catch (error) {
      showNotice(`新建话题失败：${errorMessage(error)}`)
    }
  }

  const selectPickerIndex = (index: number): void => {
    if (state.mode !== 'session-picker') return
    state = setSessionPickerIndex(state, index)
    selectPicker()
  }

  const newTopic = (): void => {
    persistCurrent()
    try {
      const created = sessions.create()
      applyTopic(created)
    } catch (error) {
      showNotice(`新建话题失败：${errorMessage(error)}`)
    }
  }

  const closeTopic = (): void => {
    persistCurrent()
    try {
      sessions.close()
      const nextRuntime =
        options.createRuntime === undefined ? runtime : options.createRuntime()
      runtime = nextRuntime
      state = createInitialState({
        provider: nextRuntime.provider,
        model: nextRuntime.model,
        traceSuffix,
        topicTitle: '未命名',
      })
      scroll = createScrollState()
      transcriptCache = undefined
      transcriptCacheState = undefined
      subscribeRuntime(nextRuntime)
      render()
    } catch (error) {
      showNotice(`关闭话题失败：${errorMessage(error)}`)
    }
  }

  const switchTopic = (id: string): void => {
    if (id.length === 0) {
      showNotice('用法：/switch <id>')
      return
    }
    persistCurrent()
    try {
      const stored = sessions.switch(id)
      applyTopic(stored)
    } catch (error) {
      showNotice(`切换话题失败：${errorMessage(error)}`)
    }
  }

  const listTopics = (): void => {
    const metas = sessions.list()
    const errors = sessions.lastErrors()
    const lines =
      metas.length === 0
        ? ['暂无话题']
        : metas.map(
            (meta) =>
              `${meta.id} · ${meta.title} · ${meta.messageCount} 条 · ${formatTime(meta.updatedAt)}`,
          )
    if (errors.length > 0) {
      lines.push(`读取失败：${errors.join('；')}`)
    }
    showNotice(lines.join('\n'))
  }

  const setCurrentTitle = (text: string): void => {
    const title = text.trim()
    if (title.length === 0) {
      showNotice('用法：/title <文字>')
      return
    }
    if (sessions.current === undefined) {
      showNotice('当前没有话题')
      return
    }
    try {
      const updated = sessions.updateCurrent({ title })
      state = setTopicTitle(state, updated.title)
      showNotice(`标题已更新：${updated.title}`)
    } catch (error) {
      showNotice(`修改标题失败：${errorMessage(error)}`)
    }
  }

  const ensureTopicForInput = (text: string): boolean => {
    try {
      if (sessions.current === undefined) {
        const created = sessions.create()
        state = setTopicTitle(state, created.title)
      }
      const updated = sessions.setTitleFromInput(text)
      if (updated !== undefined) {
        state = setTopicTitle(state, updated.title)
      }
      return true
    } catch (error) {
      showNotice(`创建话题失败：${errorMessage(error)}`)
      return false
    }
  }

  const boot = (): void => {
    const metas = sessions.list()
    const errors = sessions.lastErrors()
    let stored: ChatSession | undefined
    let warning: string | undefined
    if (metas[0] !== undefined) {
      try {
        stored = sessions.load(metas[0].id)
      } catch (error) {
        warning = `载入最近话题失败：${errorMessage(error)}`
      }
    }
    if (stored === undefined) {
      try {
        stored = sessions.create()
      } catch (error) {
        warning = `创建话题失败：${errorMessage(error)}`
      }
    }
    applyTopic(stored)
    if (errors.length > 0) state = addNotice(state, `读取话题失败：${errors.join('；')}`)
    if (warning !== undefined) state = addNotice(state, warning)
    render()
  }

  const shutdown = (code: number, cancel: boolean): void => {
    if (shuttingDown) return
    shuttingDown = true
    editorBusy = true
    editor.setBusy(true)
    editor.stop()
    output.off('resize', onResize)
    persistCurrent()
    offSession?.()
    offDelta?.()
    if (cancel) runtime.cancel('user interrupt')

    void runtime.whenIdle().finally(() => {
      persistCurrent()
      screen.finish()
      process.exitCode = code
      resolveDone?.()
    })
  }

  const onResize = (): void => {
    screen.invalidate()
    render()
  }

  const submit = (text: string): void => {
    if (shuttingDown) return
    const command = text.trim()
    if (command === '/exit') {
      shutdown(0, false)
      return
    }
    if (command === '/new') {
      newTopic()
      return
    }
    if (command === '/list') {
      listTopics()
      return
    }
    if (command === '/close') {
      closeTopic()
      return
    }
    if (command === '/switch') {
      showNotice('用法：/switch <id>')
      return
    }
    if (command.startsWith('/switch ')) {
      switchTopic(command.slice('/switch '.length).trim())
      return
    }
    if (command === '/title') {
      showNotice('用法：/title <文字>')
      return
    }
    if (command.startsWith('/title ')) {
      setCurrentTitle(command.slice('/title '.length))
      return
    }
    if (!ensureTopicForInput(text)) return

    editorBusy = true
    editor.setBusy(true)
    // A new user turn should follow the fresh output at the bottom even if
    // the user had scrolled up to inspect earlier tool rounds.
    scroll = createScrollState()
    state = setBusy(state, true)
    render()

    if (runtime.agent.status === 'running') {
      // Supplementary requirement: steer the next step instead of opening a
      // second turn. Turn/end unlocks the editor.
      try {
        runtime.agent.steer(text)
      } catch (error) {
        state = markError(state, errorMessage(error))
        unlockEditor()
        render()
      }
      return
    }

    void runtime.agent
      .run(text)
      .catch((error: unknown) => {
        state = markError(state, errorMessage(error))
      })
      .finally(() => {
        if (shuttingDown) return
        unlockEditor()
        render()
      })
  }

  editor = new TuiEditor({
    input,
    output,
    handlers: {
      onSubmit: submit,
      onCancel: () => shutdown(130, true),
      onExit: () => shutdown(0, false),
      onChange: render,
      onOpenPicker: openPicker,
      onPickerMove: (delta) => {
        state = moveSessionPicker(state, delta)
        render()
      },
      onPickerSelect: selectPicker,
      onPickerCancel: cancelPicker,
      onPickerNew: newTopicFromPicker,
      onPickerSelectIndex: selectPickerIndex,
      onScroll: handleScroll,
    },
  })

  try {
    editor.start()
  } catch {
    return startPlain(runtime, input, output)
  }

  output.on('resize', onResize)
  boot()

  await done
}

/** Plain-text fallback for pipes and terminals without raw mode. */
async function startPlain(
  runtime: AppRuntime,
  input: NodeJS.ReadStream,
  output: NodeJS.WriteStream,
): Promise<void> {
  // Plain fallback never depends on raw mode, so a failed TUI init cannot fail
  // a second time here.
  const rl = createInterface({
    input,
    output,
    terminal: false,
  })

  let streamed = false
  let shuttingDown = false
  const toolStarts = new Map<string, number>()

  const offSession = runtime.session.onEvent((event) => {
    if (shuttingDown) return
    if (event.type === 'tool/call') {
      toolStarts.set(event.data.callId, event.time)
      if (streamed) {
        output.write('\n')
        streamed = false
      }
      const args = event.data.arguments.replace(/\s+/g, ' ').slice(0, 300)
      output.write(`• ${event.data.name}(${args})\n`)
      return
    }
    if (event.type === 'tool/result') {
      const result = getToolResultsFromEvent(event)
      if (result === undefined) return
      if (streamed) {
        output.write('\n')
        streamed = false
      }
      const started = toolStarts.get(result.toolCallId)
      const duration =
        started === undefined ? '' : ` · ${Math.max(0, event.time - started)} ms`
      const summary = result.content.replace(/\s+/g, ' ').slice(0, 300)
      output.write(`  ${result.isError === true ? '✗' : '✓'} ${result.name}${duration} · ${summary}\n`)
    }
  })

  const offDelta = runtime.onDelta((delta) => {
    if (shuttingDown) return
    if (!streamed) {
      output.write('● ')
      streamed = true
    }
    output.write(delta)
  })

  const shutdown = (): void => {
    if (shuttingDown) return
    shuttingDown = true
    runtime.cancel('user interrupt')
    rl.close()
    process.exitCode = 130
  }

  rl.on('SIGINT', shutdown)
  output.write(`agent-harness · ${runtime.provider}/${runtime.model}\n`)
  output.write('输入内容开始对话；/exit 退出；Ctrl+C 中止当前轮并退出。\n\n')
  rl.setPrompt('› ')
  rl.prompt()

  try {
    for await (const line of rl) {
      if (shuttingDown) break
      const text = line.trim()
      if (text.length === 0) {
        rl.prompt()
        continue
      }
      if (text === '/exit') break

      streamed = false
      try {
        const result = await runtime.agent.run(text)
        if (streamed) {
          output.write('\n')
        } else if (result.response.length > 0) {
          output.write(`● ${result.response}\n`)
        }

        if (result.status === 'failed') {
          const message = runtime.lastError()
          if (message !== undefined) output.write(`✗ ${message}\n`)
        } else if (result.status !== 'completed' && !shuttingDown) {
          output.write(`[turn status: ${result.status}]\n`)
        }
      } catch (error) {
        if (streamed) output.write('\n')
        if (!shuttingDown) output.write(`✗ ${errorMessage(error)}\n`)
      }

      if (!shuttingDown) rl.prompt()
    }

    if (shuttingDown) await runtime.whenIdle()
  } finally {
    offSession()
    offDelta()
    rl.close()
    if (shuttingDown) output.write('\n')
    output.write('bye\n')
  }
}

function getToolResultsFromEvent(
  event: Extract<SessionEvent, { type: 'tool/result' }>,
): { toolCallId: string; name: string; content: string; isError?: boolean } | undefined {
  const message = event.data.message
  const blocks = message.content.filter(
    (block): block is {
      type: 'tool-result'
      toolCallId: string
      name: string
      content: string
      isError?: boolean
    } => block.type === 'tool-result',
  )
  return blocks[0]
}

/** Extract HH-MM-SS from `.dsh/traces/<timestamp>.jsonl`. */
function traceSuffixFromPath(path: string | undefined): string {
  if (path === undefined) return '-'
  const name = basename(path).replace(/\.jsonl$/, '')
  const match = /T(\d{2})-(\d{2})-(\d{2})/.exec(name)
  return match === null ? name : `${match[1]}-${match[2]}-${match[3]}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Line-diff writer; only changed rows are rewritten. */
class Screen {
  private readonly output: NodeJS.WriteStream
  private previous: string[] = []
  private cursorRow = 0
  private started = false
  private width = 0
  private forceRedraw = false

  constructor(output: NodeJS.WriteStream) {
    this.output = output
  }

  invalidate(): void {
    this.forceRedraw = true
  }

  render(
    frame: ViewFrame,
    width: number,
    cursorLine: number,
    cursorColumn: number,
  ): void {
    const lines = [...frame.lines]
    this.output.write('\x1b[?25l')

    if (!this.started) {
      this.output.write(lines.join('\n'))
      this.previous = lines
      this.cursorRow = lines.length - 1
      this.started = true
      this.width = width
    } else if (this.forceRedraw || this.width !== width) {
      this.fullRedraw(lines, width)
      this.forceRedraw = false
    } else {
      this.diff(lines)
    }

    this.position(cursorLine, Math.max(0, Math.min(cursorColumn, width - 1)))
    this.output.write('\x1b[?25h')
  }

  finish(): void {
    if (this.started) {
      const bottom = Math.max(0, this.previous.length - 1)
      if (bottom > this.cursorRow) {
        this.output.write(`\x1b[${bottom - this.cursorRow}B`)
      }
      this.output.write('\r\x1b[0m\x1b[?25h\n')
      this.started = false
      this.previous = []
    } else {
      this.output.write('\x1b[0m\x1b[?25h')
    }
  }

  private diff(lines: string[]): void {
    if (this.cursorRow > 0) this.output.write(`\x1b[${this.cursorRow}A`)
    const max = Math.max(this.previous.length, lines.length)

    for (let index = 0; index < max; index += 1) {
      this.output.write('\r')
      if (index < lines.length) {
        const next = lines[index] ?? ''
        if (this.previous[index] !== next) {
          this.output.write(`\x1b[2K${next}`)
        }
      } else {
        this.output.write('\x1b[2K')
      }
      if (index < max - 1) this.output.write('\n')
    }

    this.cursorRow = Math.max(0, max - 1)
    this.previous = lines
  }

  private fullRedraw(lines: string[], width: number): void {
    if (this.cursorRow > 0) this.output.write(`\x1b[${this.cursorRow}A`)
    if (this.previous.length > 0) {
      for (let index = 0; index < this.previous.length; index += 1) {
        this.output.write('\r\x1b[2K')
        if (index < this.previous.length - 1) this.output.write('\n')
      }
      if (this.previous.length > 1) {
        this.output.write(`\x1b[${this.previous.length - 1}A`)
      }
    }

    this.output.write(lines.join('\n'))
    this.previous = lines
    this.cursorRow = lines.length - 1
    this.width = width
  }

  private position(line: number, column: number): void {
    const target = Math.max(0, Math.min(line, this.previous.length - 1))
    if (this.cursorRow > target) {
      this.output.write(`\x1b[${this.cursorRow - target}A`)
    } else if (this.cursorRow < target) {
      this.output.write(`\x1b[${target - this.cursorRow}B`)
    }
    this.output.write('\r')
    if (column > 0) this.output.write(`\x1b[${column}C`)
    this.cursorRow = target
  }
}

/** Exported for tests: strip terminal control sequences from a frame. */
export function plainFrame(frame: ViewFrame): string {
  return frame.lines.map((line) => stripAnsi(line)).join('\n')
}
