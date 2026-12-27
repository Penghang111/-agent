/**
 * Harness Bench invocation parser.
 *
 * Runner starts the agent as:
 *
 *   <program> --baseurl <url> --key <temp-key> prompt "<prompt>"
 *
 * The six argv tokens are fixed by the bench protocol. Parsing stays separate
 * from the normal CLI so offline/interactive modes keep their existing behavior
 * and never require credentials on the command line.
 */

export interface BenchArguments {
  readonly baseUrl: string
  readonly apiKey: string
  readonly prompt: string
}

/** Invalid bench invocation; messages never echo the temporary key. */
export class BenchArgsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BenchArgsError'
  }
}

/** Return true when argv looks like the Runner's bench invocation. */
export function isBenchInvocation(argv: readonly string[]): boolean {
  return argv.some(
    (argument) =>
      argument === '--baseurl' ||
      argument.startsWith('--baseurl=') ||
      argument === '--key' ||
      argument.startsWith('--key='),
  )
}

/** Parse exactly `--baseurl <url> --key <key> prompt <text>`. */
export function parseBenchArgs(argv: readonly string[]): BenchArguments {
  let baseUrl: string | undefined
  let apiKey: string | undefined
  let command: string | undefined
  let promptText: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === undefined) continue

    // Everything after the `prompt` subcommand is prompt text, including
    // strings that start with `-`; the protocol treats it as one argument.
    if (command === 'prompt') {
      promptText =
        promptText === undefined ? argument : `${promptText} ${argument}`
      continue
    }

    if (argument === '--baseurl') {
      baseUrl = requireValue(argv, ++index, '--baseurl', false)
    } else if (argument.startsWith('--baseurl=')) {
      baseUrl = inlineValue(argument, '--baseurl', false)
    } else if (argument === '--key') {
      apiKey = requireValue(argv, ++index, '--key', true)
    } else if (argument.startsWith('--key=')) {
      apiKey = inlineValue(argument, '--key', true)
    } else if (argument.startsWith('-')) {
      throw new BenchArgsError(`未知参数：${argument}`)
    } else if (command === undefined) {
      command = argument
    } else {
      throw new BenchArgsError(`未知位置参数：${argument}`)
    }
  }

  if (baseUrl === undefined || baseUrl.length === 0) {
    throw new BenchArgsError('bench 模式缺少 --baseurl')
  }
  if (apiKey === undefined || apiKey.length === 0) {
    throw new BenchArgsError('bench 模式缺少 --key')
  }
  assertHttpUrl(baseUrl)

  if (command !== 'prompt') {
    throw new BenchArgsError(
      'bench 模式要求 prompt 子命令：dsh --baseurl <url> --key <key> prompt "<提示词>"',
    )
  }
  const prompt = promptText ?? ''
  if (prompt.trim().length === 0) {
    throw new BenchArgsError('bench 模式需要非空提示词')
  }

  return { baseUrl, apiKey, prompt }
}

function requireValue(
  argv: readonly string[],
  index: number,
  option: string,
  secret: boolean,
): string {
  const value = argv[index]
  if (value === undefined || value.trim().length === 0) {
    throw new BenchArgsError(`${option} 需要一个值`)
  }
  if (secret && value.startsWith('-')) {
    throw new BenchArgsError(`${option} 需要一个值`)
  }
  return secret ? value : value.trim()
}

function inlineValue(
  argument: string,
  option: string,
  secret: boolean,
): string {
  const value = argument.slice(option.length + 1)
  if (value.trim().length === 0) {
    throw new BenchArgsError(`${option} 需要一个值`)
  }
  return secret ? value : value.trim()
}

function assertHttpUrl(value: string): void {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new BenchArgsError('--baseurl 不是合法 URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BenchArgsError('--baseurl 只支持 http/https')
  }
}
