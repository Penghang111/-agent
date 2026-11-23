/**
 * App-layer configuration parsing and validation.
 *
 * `parseArgs()` is a pure argv parser. `resolveConfig()` applies defaults,
 * provider whitelist checks, API-key checks and config-path validation so the
 * entry point can fail before creating readline or a provider adapter.
 */

import { existsSync } from 'node:fs'
import { DEFAULT_PRESET_ID } from './presets/types'

export type AppMode = 'interactive' | 'prompt' | 'help'

export interface Config {
  readonly mode: AppMode
  readonly provider: string
  readonly model: string
  readonly preset?: string
  readonly configPath?: string
  readonly promptText?: string
}

export interface ParsedArgs {
  readonly mode: AppMode
  readonly provider?: string
  readonly model?: string
  readonly preset?: string
  readonly configPath?: string
  readonly promptText?: string
}

export interface ConfigEnvironment {
  readonly DEEPSEEK_API_KEY?: string
  readonly DEEPSEEK_MODEL?: string
  readonly OPENAI_API_KEY?: string
}

export const DEFAULT_PROVIDER = 'scripted'

const SUPPORTED_PROVIDERS: readonly string[] = ['scripted', 'echo', 'deepseek']

/** Providers that need a real API key before they can be constructed. */
export const LIVE_PROVIDER_KEYS: Readonly<Record<string, string>> = {
  deepseek: 'DEEPSEEK_API_KEY',
  openai: 'OPENAI_API_KEY',
}

/** Invalid user input; the entry point prints it and exits 1. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

/** Parse argv without touching the environment or filesystem. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  if (argv.includes('--help') || argv.includes('-h')) {
    return { mode: 'help' }
  }

  let provider: string | undefined
  let model: string | undefined
  let preset: string | undefined
  let configPath: string | undefined
  const positionals: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === undefined) continue

    if (argument === '--provider') {
      provider = requireValue(argv, ++index, '--provider')
    } else if (argument.startsWith('--provider=')) {
      provider = requireInlineValue(argument, '--provider')
    } else if (argument === '--model') {
      model = requireValue(argv, ++index, '--model')
    } else if (argument.startsWith('--model=')) {
      model = requireInlineValue(argument, '--model')
    } else if (argument === '--preset') {
      preset = requireValue(argv, ++index, '--preset')
    } else if (argument.startsWith('--preset=')) {
      preset = requireInlineValue(argument, '--preset')
    } else if (argument === '--config') {
      configPath = requireValue(argv, ++index, '--config')
    } else if (argument.startsWith('--config=')) {
      configPath = requireInlineValue(argument, '--config')
    } else if (argument.startsWith('-')) {
      throw new ConfigError(`未知参数：${argument}`)
    } else {
      positionals.push(argument)
    }
  }

  const command = positionals[0]
  let mode: AppMode = 'interactive'
  let promptText: string | undefined

  if (command === 'help') {
    mode = 'help'
  } else if (command === 'prompt') {
    mode = 'prompt'
    promptText = positionals.slice(1).join(' ').trim()
    if (promptText.length === 0) {
      throw new ConfigError('prompt 模式需要提示词，例如：dsh prompt "你好"')
    }
  } else if (command !== undefined) {
    throw new ConfigError(`未知命令：${command}`)
  }

  return {
    mode,
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(preset === undefined ? {} : { preset }),
    ...(configPath === undefined ? {} : { configPath }),
    ...(promptText === undefined ? {} : { promptText }),
  }
}

/**
 * Resolve defaults and validate provider/key/config-path.
 *
 * `fileExists` is injectable so this stays testable without touching disks.
 * Help bypasses validation: it must work without a key.
 */
export function resolveConfig(
  parsed: ParsedArgs,
  env: ConfigEnvironment = process.env,
  fileExists: (path: string) => boolean = (path) => existsSync(path),
): Config {
  if (parsed.mode === 'help') {
    return {
      mode: 'help',
      provider: DEFAULT_PROVIDER,
      model: defaultModel(DEFAULT_PROVIDER, env),
      preset: DEFAULT_PRESET_ID,
    }
  }

  const provider = parsed.provider ?? DEFAULT_PROVIDER

  const missingKey = missingApiKey(provider, env)
  if (missingKey !== undefined) {
    throw new ConfigError(
      `缺少 ${missingKey}：live 模式需要真实 API key。` +
        '请先 cp .env.example .env 并填写，或通过环境变量注入；' +
        '离线模式 dsh / npm run chat 不需要任何 key。',
    )
  }

  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    if (provider === 'openai') {
      throw new ConfigError(`该 provider 尚未实现：${provider}`)
    }
    throw new ConfigError(
      `未知 provider：${provider}（可用：${SUPPORTED_PROVIDERS.join('、')}）`,
    )
  }

  if (parsed.configPath !== undefined && !fileExists(parsed.configPath)) {
    throw new ConfigError(`配置文件不存在：${parsed.configPath}`)
  }

  return {
    mode: parsed.mode,
    provider,
    model: parsed.model ?? defaultModel(provider, env),
    preset: parsed.preset ?? DEFAULT_PRESET_ID,
    ...(parsed.configPath === undefined ? {} : { configPath: parsed.configPath }),
    ...(parsed.promptText === undefined ? {} : { promptText: parsed.promptText }),
  }
}

/** Default model: `DEEPSEEK_MODEL` for DeepSeek, otherwise `<provider>-chat`. */
export function defaultModel(
  provider: string,
  env: ConfigEnvironment = process.env,
): string {
  if (provider === 'deepseek') {
    const fromEnv = env.DEEPSEEK_MODEL?.trim()
    if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  }
  return `${provider}-chat`
}

/** Return the missing key name for a live provider, or undefined if ready. */
export function missingApiKey(
  provider: string,
  env: ConfigEnvironment = process.env,
): string | undefined {
  const key = LIVE_PROVIDER_KEYS[provider]
  if (key === undefined) return undefined
  const value = env[key as keyof ConfigEnvironment]
  return value === undefined || value.trim().length === 0 ? key : undefined
}

function requireValue(
  argv: readonly string[],
  index: number,
  option: string,
): string {
  const value = argv[index]
  if (value === undefined || value.trim().length === 0) {
    throw new ConfigError(`${option} 需要一个值`)
  }
  return value
}

function requireInlineValue(argument: string, option: string): string {
  const value = argument.slice(option.length + 1).trim()
  if (value.length === 0) throw new ConfigError(`${option} 需要一个值`)
  return value
}
