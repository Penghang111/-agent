/**
 * Pure view rendering for the four-zone TUI.
 *
 * No I/O, no timers. Callers pass state/theme/width and receive strings or a
 * Frame; `tui/index.ts` performs the actual terminal writes.
 */

import type {
  SessionPickerState,
  TuiState,
  TranscriptItem,
  ToolItem,
} from './state'
import { stripAnsi } from './theme'
import type { Theme, WelcomeColor } from './theme'

export const SYMBOLS = {
  user: '›',
  assistant: '●',
  tool: '•',
  success: '✓',
  error: '✗',
  warning: '!',
  topLeft: '┌',
  topRight: '┐',
  bottomLeft: '└',
  bottomRight: '┘',
  vertical: '│',
  horizontal: '─',
  teeLeft: '├',
  teeRight: '┤',
} as const

export interface ViewInput {
  readonly text: string
  readonly cursor: number
  readonly disabled?: boolean
}

export interface RenderOptions {
  readonly width: number
  readonly maxTranscriptLines?: number
  /** First visible line from the top of the full transcript buffer. */
  readonly scrollOffset?: number
  /** Follow the bottom when true; ignored when the buffer fits. */
  readonly follow?: boolean
  /** Pre-rendered full transcript; scrolling reuses it instead of re-rendering. */
  readonly transcript?: readonly string[]
}

export interface ViewFrame {
  readonly lines: readonly string[]
  readonly inputLineStart: number
  readonly inputCursorLine: number
  readonly inputCursorColumn: number
  /** Full transcript line count, before viewport clipping. */
  readonly totalTranscriptLines: number
  /** Effective first visible line. */
  readonly scrollOffset: number
  readonly maxScrollOffset: number
  /** Visible content lines (excluding ↑/↓ hints). */
  readonly viewportHeight: number
}

const STARTUP_LINES = [
  'agent-harness — 命令行智能体',
  '你好，今天想做点什么？',
  '试试：/1 用 websearch 查一下 TypeScript 热点、/2 解释一下这个项目的 core 结构、/3 写一段快速排序',
]

/**
 * 24×12 "噜噜" welcome mascot. Region letters are resolved to theme colors
 * (or monochrome glyphs when color is disabled) by renderMascot().
 *
 * H head/body yellow, E ear, O muzzle, S shorts, F fruit, G stem, B eye,
 * W highlight, M smile.
 */
const MASCOT_WIDTH = 24
const MASCOT_MIN_CONTENT_WIDTH = MASCOT_WIDTH + 4
const MASCOT_ROWS = [
  '...........GG...........',
  '.........FFFFFF.........',
  '........FFFFFFFF........',
  '..E.....FFFFFFFF.....E..',
  '.EEE...HHHHHHHHHH...EEE.',
  '..HHHHHBBBHHHHBBBHHHHH..',
  '..HHHHHWBBHHHHBBWHHHHH..',
  '..HHHOOOOOOOOOOOOOOHHH..',
  '..HHHOOOOOOMMOOOOOOHHH..',
  '..HHHHHHHHHHHHHHHHHHHH..',
  '..HHSSSSSSSSSSSSSSSSHH..',
  '....HHHH........HHHH....',
] as const

interface MascotStyle {
  readonly color: WelcomeColor
  readonly colorGlyph: string
  readonly monoGlyph: string
}

const MASCOT_STYLES: Readonly<Record<string, MascotStyle>> = {
  H: { color: 'body', colorGlyph: '█', monoGlyph: '█' },
  E: { color: 'body', colorGlyph: '█', monoGlyph: '█' },
  O: { color: 'muzzle', colorGlyph: '▓', monoGlyph: '▓' },
  S: { color: 'shorts', colorGlyph: '▒', monoGlyph: '▒' },
  F: { color: 'fruit', colorGlyph: '●', monoGlyph: '●' },
  G: { color: 'stem', colorGlyph: '▲', monoGlyph: '▲' },
  B: { color: 'eye', colorGlyph: '◉', monoGlyph: '◉' },
  W: { color: 'highlight', colorGlyph: '○', monoGlyph: '○' },
  M: { color: 'smile', colorGlyph: '‿', monoGlyph: '‿' },
}

const SHORTCUTS =
  'Enter 发送 · Shift+Enter 换行 · Tab 会话 · 滚轮/Shift+↑↓ · PgUp/PgDn · Home/End · /exit/Ctrl+C'

export function renderStatusBar(state: TuiState, theme: Theme, width: number): string {
  const trace = state.traceSuffix.length > 0 ? state.traceSuffix : '-'
  const messageCount = state.items.filter((item) => item.kind !== 'notice').length
  const line =
    theme.tokens.accent('agent-harness') +
    theme.tokens.muted(' · ') +
    theme.tokens.text(`${state.provider}/${state.model}`) +
    theme.tokens.muted(' · ') +
    theme.tokens.text(`话题 ${state.topicTitle}`) +
    theme.tokens.muted(` · ${messageCount} 条 · `) +
    theme.tokens.text(`turn ${state.turn}`) +
    theme.tokens.muted(` · trace ${trace}`)
  return contentLine(line, theme, width)
}

export function renderStartup(
  theme: Theme,
  width: number,
  includeMascot = true,
): string[] {
  const contentWidth = Math.max(1, width - 4)
  const lines: string[] = []

  if (includeMascot) {
    lines.push(...renderMascotBlock(theme, contentWidth))
  }

  for (const raw of STARTUP_LINES) {
    for (const line of wrapText(raw, Math.max(1, contentWidth - 2))) {
      lines.push('  ' + theme.tokens.text(line))
    }
  }
  return lines
}

/** Indented mascot block for a given content width; empty when too narrow. */
function renderMascotBlock(theme: Theme, contentWidth: number): string[] {
  if (contentWidth < MASCOT_MIN_CONTENT_WIDTH) return []
  const indent = Math.max(2, Math.floor((contentWidth - MASCOT_WIDTH) / 2))
  return renderMascot(theme).map((line) => ' '.repeat(indent) + line)
}

/** Render the colored or monochrome mascot; no raw ANSI lives in this file. */
export function renderMascot(theme: Theme): string[] {
  return MASCOT_ROWS.map((row) => {
    let output = ''
    let index = 0
    while (index < row.length) {
      const code = row[index] ?? ' '
      if (code === ' ') {
        output += ' '
        index += 1
        continue
      }
      let end = index + 1
      while (end < row.length && row[end] === code) end += 1
      const style: MascotStyle | undefined = MASCOT_STYLES[code]
      if (style === undefined) {
        output += ' '.repeat(end - index)
      } else {
        const glyph = theme.enabled ? style.colorGlyph : style.monoGlyph
        output += theme.welcome[style.color](glyph.repeat(end - index))
      }
      index = end
    }
    return output.replace(/ +$/, '')
  })
}

/** Render the modal session picker inside the session area. */
export function renderSessionPicker(
  picker: SessionPickerState,
  theme: Theme,
  width: number,
  maxLines?: number,
): string[] {
  const contentWidth = Math.max(1, width - 4)
  const available =
    maxLines === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(maxLines))
  const lines = [theme.tokens.accent('历史会话')]
  const hint = theme.tokens.muted(
    '↑↓ 选择  Enter 进入  N 新建  Esc 返回',
  )
  const budget = Math.max(0, available - 2)
  const items = picker.items
  const selectedIndex = Math.max(
    0,
    Math.min(picker.selectedIndex, Math.max(0, items.length - 1)),
  )

  if (budget > 0) {
    if (items.length === 0) {
      lines.push('  ' + theme.tokens.muted('暂无历史会话'))
    } else {
      const start =
        items.length <= budget
          ? 0
          : Math.max(
              0,
              Math.min(
                selectedIndex - Math.floor((budget - 1) / 2),
                items.length - budget,
              ),
            )
      for (let index = start; index < Math.min(items.length, start + budget); index += 1) {
        const item = items[index]
        if (item === undefined) continue
        const selected = index === selectedIndex
        const marker = selected
          ? theme.tokens.accent('› ')
          : '  '
        const title = selected
          ? theme.tokens.accent(item.title)
          : theme.tokens.text(item.title)
        const meta = theme.tokens.muted(
          ` · ${item.messageCount} 条 · ${formatPickerTime(item.updatedAt)}`,
        )
        lines.push(marker + title + meta)
      }
    }
  }

  lines.push(hint)
  return lines.slice(0, available).map((line) => truncateVisible(line, contentWidth))
}

function formatPickerTime(value: number): string {
  return new Date(value).toISOString().replace('T', ' ').slice(0, 16)
}

export function renderTranscript(state: TuiState, theme: Theme, width: number): string[] {
  const contentWidth = Math.max(1, width - 4)
  const lines: string[] = []

  if (state.items.length === 0 && state.streamingText.length === 0) {
    lines.push(...renderStartup(theme, width, state.error === undefined))
  }

  for (const item of state.items) {
    lines.push(...renderItem(item, theme, contentWidth))
  }

  if (state.streamingText.length > 0) {
    lines.push(
      ...renderAssistant(state.streamingText, true, theme, contentWidth),
    )
  }

  if (state.error !== undefined) {
    lines.push(...renderError(state.error, theme, contentWidth))
  }

  return lines
}

export function renderInput(input: ViewInput, theme: Theme, width: number): string[] {
  const color = input.disabled === true ? theme.tokens.muted : theme.tokens.text
  const prefix = input.disabled === true
    ? theme.tokens.muted(`${SYMBOLS.user} `)
    : theme.tokens.accent(`${SYMBOLS.user} `)
  const contentWidth = Math.max(1, width - 4)
  const avail = Math.max(1, contentWidth - 2)
  const lines = wrapText(input.text, avail)
  if (lines.length === 0) lines.push('')
  return lines.map((line, index) =>
    index === 0 ? prefix + color(line) : '  ' + color(line),
  )
}

export function renderShortcuts(theme: Theme, width: number): string {
  return contentLine(theme.tokens.muted(SHORTCUTS), theme, width)
}

export function renderFrame(
  state: TuiState,
  input: ViewInput,
  theme: Theme,
  options: RenderOptions,
): ViewFrame {
  const width = Math.max(20, options.width)
  const contentWidth = Math.max(1, width - 4)
  const borderLine = (left: string, right: string): string =>
    theme.tokens.border(left + SYMBOLS.horizontal.repeat(width - 2) + right)
  const box = (value: string): string => contentLine(value, theme, width)

  const pickerMode = state.mode === 'session-picker' && state.picker !== undefined
  const transcript = pickerMode
    ? renderSessionPicker(
        state.picker as SessionPickerState,
        theme,
        width,
        options.maxTranscriptLines,
      )
    : options.transcript ?? renderTranscript(state, theme, width)
  const totalTranscriptLines = transcript.length
  let visibleTranscript = transcript
  let scrollOffset = 0
  let maxScrollOffset = 0
  let viewportHeight = totalTranscriptLines

  const available = options.maxTranscriptLines
  if (!pickerMode && available !== undefined && totalTranscriptLines > available) {
    const reserve = Math.min(2, Math.max(0, available - 1))
    const contentHeight = Math.max(1, available - reserve)
    maxScrollOffset = Math.max(0, totalTranscriptLines - contentHeight)
    const follow = options.follow ?? true
    scrollOffset = follow
      ? maxScrollOffset
      : Math.max(
          0,
          Math.min(options.scrollOffset ?? maxScrollOffset, maxScrollOffset),
        )
    const end = Math.min(totalTranscriptLines, scrollOffset + contentHeight)
    const above = scrollOffset
    const below = totalTranscriptLines - end
    const topHints: string[] = []
    const bottomHints: string[] = []
    if (above > 0 && reserve > 0) {
      topHints.push(theme.tokens.muted(`↑ 还有 ${above} 行`))
    }
    if (below > 0 && topHints.length < reserve) {
      bottomHints.push(theme.tokens.muted(`↓ 还有 ${below} 行`))
    }
    visibleTranscript = [
      ...topHints,
      ...transcript.slice(scrollOffset, end),
      ...bottomHints,
    ]
    viewportHeight = contentHeight
  }

  const inputLines = renderInput(input, theme, width)
  const cursor = inputCursorPosition(input, width)

  const lines: string[] = [
    borderLine(SYMBOLS.topLeft, SYMBOLS.topRight),
    renderStatusBar(state, theme, width),
    borderLine(SYMBOLS.teeLeft, SYMBOLS.teeRight),
    ...visibleTranscript.map(box),
    borderLine(SYMBOLS.teeLeft, SYMBOLS.teeRight),
    ...inputLines.map(box),
    borderLine(SYMBOLS.teeLeft, SYMBOLS.teeRight),
    renderShortcuts(theme, width),
    borderLine(SYMBOLS.bottomLeft, SYMBOLS.bottomRight),
  ]

  const inputLineStart = 4 + visibleTranscript.length
  return {
    lines,
    inputLineStart,
    inputCursorLine: inputLineStart + cursor.line,
    inputCursorColumn: 4 + cursor.column,
    totalTranscriptLines,
    scrollOffset,
    maxScrollOffset,
    viewportHeight,
  }
}

/** Compute the cursor row/column inside the wrapped input area. */
export function inputCursorPosition(
  input: ViewInput,
  width: number,
): { line: number; column: number } {
  const contentWidth = Math.max(1, width - 4)
  const avail = Math.max(1, contentWidth - 2)
  const chars = Array.from(input.text)
  const before = chars.slice(0, Math.max(0, Math.min(input.cursor, chars.length))).join('')
  const segments = before.split('\n')
  let line = 0
  for (let index = 0; index < segments.length - 1; index += 1) {
    line += wrapText(segments[index] ?? '', avail).length
  }
  const last = segments.at(-1) ?? ''
  const wrapped = wrapText(last, avail)
  line += Math.max(0, wrapped.length - 1)
  return { line, column: displayWidth(wrapped.at(-1) ?? '') }
}

function renderItem(item: TranscriptItem, theme: Theme, width: number): string[] {
  switch (item.kind) {
    case 'user': {
      const body = wrapText(item.text, Math.max(1, width - 2))
      return body.map((line, index) =>
        index === 0
          ? theme.tokens.accent(`${SYMBOLS.user} `) + theme.tokens.text(line)
          : '  ' + theme.tokens.text(line),
      )
    }

    case 'assistant':
      return renderAssistant(item.text, item.streaming, theme, width)

    case 'tool':
      return renderTool(item, theme, width)

    case 'error':
      return renderError(item.text, theme, width)

    case 'notice':
      return wrapText(item.text, Math.max(1, width - 2)).map(
        (line) => '  ' + theme.tokens.muted(line),
      )
  }
}

function renderAssistant(
  text: string,
  _streaming: boolean,
  theme: Theme,
  width: number,
): string[] {
  // Keep assistant replies compact so multi-round tool calls stay visible in
  // the transcript viewport. The welcome mascot remains on the empty startup
  // screen only.
  const body = renderMarkdownLite(text, theme, Math.max(1, width - 2))
  return body.map((line, index) =>
    index === 0
      ? theme.tokens.text(`${SYMBOLS.assistant} `) + line
      : '  ' + line,
  )
}

function renderTool(item: ToolItem, theme: Theme, width: number): string[] {
  const lines: string[] = []

  // Keep the call line after a result arrives. state.ts updates the same item
  // in place, so without this the pending `• name(args)` line is replaced by
  // the result line instead of remaining in the transcript.
  if (item.status === 'pending' || item.arguments.trim().length > 0) {
    lines.push(renderToolCall(item, theme, width))
  }
  if (item.status !== 'pending') {
    lines.push(renderToolResult(item, theme, width))
  }

  return lines
}

function renderToolCall(item: ToolItem, theme: Theme, width: number): string {
  const head = `  ${SYMBOLS.tool} ${item.name}(`
  const available = Math.max(2, width - displayWidth(head) - 1)
  const args = truncatePlain(formatToolArguments(item.arguments), available)
  return (
    theme.tokens.text(head) +
    theme.tokens.code(args) +
    theme.tokens.text(')')
  )
}

function renderToolResult(item: ToolItem, theme: Theme, width: number): string {
  const symbol = item.status === 'success' ? SYMBOLS.success : SYMBOLS.error
  const color = item.status === 'success' ? theme.tokens.success : theme.tokens.error
  const label = 'tool/result'
  const name = item.name.trim().length > 0 ? item.name.trim() : 'tool'
  const duration =
    item.durationMs === undefined ? '' : ` · ${Math.round(item.durationMs)} ms`
  const prefix = `  ${symbol} ${label} · ${name}${duration} · `
  const summary = truncatePlain(
    (item.summary ?? '').replace(/\s+/g, ' '),
    Math.max(2, width - displayWidth(prefix)),
  )
  const summaryColor =
    item.status === 'success' ? theme.tokens.muted : theme.tokens.error
  return (
    color(`  ${symbol} `) +
    theme.tokens.text(label) +
    theme.tokens.muted(` · ${name}${duration} · `) +
    summaryColor(summary)
  )
}

/** Canonicalize model-supplied JSON; fall back to the raw string if invalid. */
function formatToolArguments(raw: string): string {
  const text = raw.trim()
  if (text.length === 0) return '{}'
  try {
    return JSON.stringify(JSON.parse(text))
  } catch {
    return text
  }
}

function renderError(text: string, theme: Theme, width: number): string[] {
  const body = wrapText(text, Math.max(1, width - 2))
  return body.map((line, index) =>
    index === 0
      ? theme.tokens.error(`${SYMBOLS.error} `) + theme.tokens.error(line)
      : '  ' + theme.tokens.error(line),
  )
}

/** Minimal Markdown: fenced code indentation, inline code and bold. */
function renderMarkdownLite(text: string, theme: Theme, width: number): string[] {
  const out: string[] = []
  let inCode = false

  for (const raw of text.split('\n')) {
    if (raw.trim().startsWith('```')) {
      inCode = !inCode
      continue
    }

    if (inCode) {
      for (const line of wrapText(raw, Math.max(1, width - 2))) {
        out.push('  ' + theme.tokens.text(line))
      }
      continue
    }

    for (const line of wrapText(raw, width)) {
      out.push(formatInline(line, theme))
    }
  }

  if (out.length === 0) out.push('')
  return out
}

function formatInline(line: string, theme: Theme): string {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts
    .map((part) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        const inner = part.slice(2, -2)
        if (!theme.enabled) return inner
        // Some terminal fonts/emulators render bold CJK glyphs as blank cells
        // (the regular face has the glyph, the bold face does not). Keep CJK
        // emphasis at normal weight; only ASCII switches to the bold face.
        if (/[^\x00-\x7f]/.test(inner)) return theme.tokens.text(inner)
        const colored = theme.tokens.text(inner)
        return `\x1b[1m${colored}\x1b[22m`
      }
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return theme.tokens.code(part)
      }
      // A bold span split by line wrapping leaves `**` at the edge; strip the
      // orphan markers so they never appear as literal text.
      return theme.tokens.text(part.replace(/\*\*/g, ''))
    })
    .join('')
}

function contentLine(value: string, theme: Theme, width: number): string {
  const contentWidth = Math.max(1, width - 4)
  const clipped = truncateVisible(value, contentWidth)
  const padding = ' '.repeat(
    Math.max(0, contentWidth - displayWidth(clipped)),
  )
  return (
    theme.tokens.border(SYMBOLS.vertical) +
    ' ' +
    clipped +
    padding +
    ' ' +
    theme.tokens.border(SYMBOLS.vertical)
  )
}

/** Display width with a small East-Asian-wide range; ANSI is ignored. */
export function displayWidth(value: string): number {
  let width = 0
  for (const char of stripAnsi(value)) {
    width += charWidth(char.codePointAt(0) ?? 0)
  }
  return width
}

export function wrapText(value: string, width: number): string[] {
  const max = Math.max(1, width)
  const result: string[] = []

  for (const raw of value.split('\n')) {
    if (raw.length === 0) {
      result.push('')
      continue
    }
    let line = ''
    let lineWidth = 0
    for (const char of raw) {
      const charWidthValue = charWidth(char.codePointAt(0) ?? 0)
      if (lineWidth + charWidthValue > max && line.length > 0) {
        result.push(line)
        line = ''
        lineWidth = 0
      }
      line += char
      lineWidth += charWidthValue
    }
    result.push(line)
  }

  return result
}

function truncatePlain(value: string, width: number): string {
  if (displayWidth(value) <= width) return value
  let result = ''
  let used = 0
  for (const char of value) {
    const next = used + charWidth(char.codePointAt(0) ?? 0)
    if (next > Math.max(0, width - 1)) break
    result += char
    used = next
  }
  return result + '…'
}

function truncateVisible(value: string, width: number): string {
  if (displayWidth(value) <= width) return value
  let result = ''
  let used = 0
  let index = 0
  while (index < value.length) {
    const ansi = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(value.slice(index))
    if (ansi !== null) {
      result += ansi[0]
      index += ansi[0].length
      continue
    }
    const codePoint = value.codePointAt(index)
    if (codePoint === undefined) break
    const char = String.fromCodePoint(codePoint)
    const next = used + charWidth(codePoint)
    if (next > Math.max(0, width - 1)) break
    result += char
    used = next
    index += char.length
  }
  return `${result}…\x1b[0m`
}

function charWidth(codePoint: number): number {
  if (codePoint === 0) return 0
  if (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f)
  ) {
    return 0
  }
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}
