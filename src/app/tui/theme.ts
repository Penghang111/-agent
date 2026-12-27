/**
 * Semantic color tokens for the terminal UI.
 *
 * Values are fixed by `docs/tui-style.md`. When `NO_COLOR=1` or TERM does not
 * advertise 256/truecolor support, token functions return the input unchanged
 * so output contains no ESC sequences.
 */

export type ColorToken =
  | 'text'
  | 'muted'
  | 'accent'
  | 'border'
  | 'success'
  | 'warning'
  | 'error'
  | 'code'

export interface ThemeEnv {
  readonly NO_COLOR?: string
  readonly TERM?: string
  readonly [key: string]: string | undefined
}

export const TOKEN_HEX: Readonly<Record<ColorToken, string>> = {
  text: '#E6E6E6',
  muted: '#8B8B8B',
  accent: '#5E9EFF',
  border: '#3A3A3A',
  success: '#3FB950',
  warning: '#D29922',
  error: '#F85149',
  code: '#A5D6FF',
}

export const TOKEN_ANSI: Readonly<Record<ColorToken, string>> = {
  text: '\x1b[38;2;230;230;230m',
  muted: '\x1b[38;2;139;139;139m',
  accent: '\x1b[38;2;94;158;255m',
  border: '\x1b[38;2;58;58;58m',
  success: '\x1b[38;2;63;185;80m',
  warning: '\x1b[38;2;210;153;34m',
  error: '\x1b[38;2;248;81;73m',
  code: '\x1b[38;2;165;214;255m',
}

export type Colorize = (value: string) => string

/** Welcome mascot palette; separate from the eight semantic UI tokens. */
export type WelcomeColor =
  | 'body'
  | 'muzzle'
  | 'shorts'
  | 'fruit'
  | 'stem'
  | 'eye'
  | 'highlight'
  | 'smile'

export const WELCOME_HEX: Readonly<Record<WelcomeColor, string>> = {
  body: '#FFD93B',
  muzzle: '#FF8C42',
  shorts: '#FF8C42',
  fruit: '#FF9F1C',
  stem: '#6AB04C',
  eye: '#1E5AA8',
  highlight: '#FFFFFF',
  smile: '#4A2C17',
}

export const WELCOME_ANSI: Readonly<Record<WelcomeColor, string>> = {
  body: '\x1b[38;2;255;217;59m',
  muzzle: '\x1b[38;2;255;140;66m',
  shorts: '\x1b[38;2;255;140;66m',
  fruit: '\x1b[38;2;255;159;28m',
  stem: '\x1b[38;2;106;176;76m',
  eye: '\x1b[38;2;30;90;168m',
  highlight: '\x1b[38;2;255;255;255m',
  smile: '\x1b[38;2;74;44;23m',
}

export interface Theme {
  readonly enabled: boolean
  readonly tokens: Readonly<Record<ColorToken, Colorize>>
  readonly welcome: Readonly<Record<WelcomeColor, Colorize>>
}

/** Color is enabled only for a color-capable TERM and NO_COLOR != 1. */
export function colorsEnabled(env: ThemeEnv = process.env): boolean {
  if (env.NO_COLOR === '1') return false
  const term = (env.TERM ?? '').toLowerCase()
  return term.includes('256color') || term.includes('truecolor')
}

/** Build a theme for an explicit environment (handy for tests). */
export function createTheme(env: ThemeEnv = process.env): Theme {
  const enabled = colorsEnabled(env)
  const make = (token: ColorToken): Colorize => {
    if (!enabled) return (value) => value
    const prefix = TOKEN_ANSI[token]
    return (value) => `${prefix}${value}\x1b[0m`
  }
  const makeWelcome = (color: WelcomeColor): Colorize => {
    if (!enabled) return (value) => value
    const prefix = WELCOME_ANSI[color]
    return (value) => `${prefix}${value}\x1b[0m`
  }

  return {
    enabled,
    tokens: {
      text: make('text'),
      muted: make('muted'),
      accent: make('accent'),
      border: make('border'),
      success: make('success'),
      warning: make('warning'),
      error: make('error'),
      code: make('code'),
    },
    welcome: {
      body: makeWelcome('body'),
      muzzle: makeWelcome('muzzle'),
      shorts: makeWelcome('shorts'),
      fruit: makeWelcome('fruit'),
      stem: makeWelcome('stem'),
      eye: makeWelcome('eye'),
      highlight: makeWelcome('highlight'),
      smile: makeWelcome('smile'),
    },
  }
}

/** Default theme, resolved from the current process environment. */
export const defaultTheme: Theme = createTheme()

/** Eight named token helpers bound to the default theme. */
export const text: Colorize = (value) => defaultTheme.tokens.text(value)
export const muted: Colorize = (value) => defaultTheme.tokens.muted(value)
export const accent: Colorize = (value) => defaultTheme.tokens.accent(value)
export const border: Colorize = (value) => defaultTheme.tokens.border(value)
export const success: Colorize = (value) => defaultTheme.tokens.success(value)
export const warning: Colorize = (value) => defaultTheme.tokens.warning(value)
export const error: Colorize = (value) => defaultTheme.tokens.error(value)
export const code: Colorize = (value) => defaultTheme.tokens.code(value)

/** Remove ANSI CSI/OSC sequences for width calculations and tests. */
export function stripAnsi(value: string): string {
  return value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
}
