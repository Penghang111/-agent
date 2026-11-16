/**
 * App entry point.
 *
 * `parseArgs()` / `resolveConfig()` finish all validation before any readline or
 * provider adapter is created. Both prompt and interactive modes then share the
 * same `createRuntime()` assembly.
 */

import { stdin, stderr, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { ConfigError, parseArgs, resolveConfig } from './config'
import type { Config } from './config'
import { runOnce } from './prompt'
import { createRuntime } from './runtime'
import type { AppRuntime } from './runtime'
import { createTrace } from './trace'
import type { Trace } from './trace'

const HELP_TEXT = `Usage: dsh [options] [command] [prompt]

Commands:
  (default)             Start an interactive chat
  prompt <text>         Send one prompt, print the answer, then exit
  help                  Show this help

Arguments:
  prompt                Prompt text used by the prompt command

Options:
  --provider <name>     Provider: scripted | echo | deepseek (default: scripted)
  --model <name>        Model name (default: <provider>-chat / DEEPSEEK_MODEL)
  --config <path>       Config file path (must exist)
  -h, --help            Show this help
`

/** Entry point used by `src/main.ts` and the `dsh` launcher. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  let config: Config
  try {
    config = resolveConfig(parseArgs(argv))
  } catch (error) {
    if (error instanceof ConfigError) {
      stderr.write(`${error.message}\n`)
      process.exitCode = 1
      return
    }
    throw error
  }

  if (config.mode === 'help') {
    stdout.write(HELP_TEXT)
    return
  }

  const trace = createTrace(config)
  trace.write('app/start', {
    mode: config.mode,
    provider: config.provider,
    model: config.model,
  })

  try {
    if (config.mode === 'prompt') {
      const runtime = createRuntime(config, { trace })
      const code = await runOnce(runtime, config.promptText ?? '')
      trace.write('app/end', { status: code === 0 ? 'ok' : 'error', code })
      process.exitCode = code
      return
    }

    await runInteractive(config, trace)
    trace.write('app/end', {
      status: process.exitCode === 130 ? 'cancelled' : 'ok',
      code: process.exitCode ?? 0,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    stderr.write(`error: ${message}\n`)
    trace.write('app/error', { status: 'error' })
    process.exitCode = 1
  }
}

async function runInteractive(config: Config, trace: Trace): Promise<void> {
  let shuttingDown = false
  let streamed = false

  const onDelta = (delta: string): void => {
    if (!streamed) {
      stdout.write('assistant> ')
      streamed = true
    }
    stdout.write(delta)
  }

  // Runtime (and provider/key wiring) is created before readline so startup
  // failures cannot leave a non-interactive process waiting on stdin.
  const runtime: AppRuntime = createRuntime(config, { onDelta, trace })

  const rl = createInterface({
    input: stdin,
    output: stdout,
    terminal: process.stdin.isTTY === true,
  })

  const shutdown = (): void => {
    if (shuttingDown) return
    shuttingDown = true
    runtime.cancel('user interrupt')
    rl.close()
    process.exitCode = 130
  }

  rl.on('SIGINT', shutdown)

  stdout.write(`agent-harness chat (${config.provider}/${config.model})\n`)
  stdout.write('输入内容开始对话；/exit 退出；Ctrl+C 中止当前轮并退出。\n\n')

  rl.setPrompt('you> ')
  rl.prompt()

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
        stdout.write('\n')
      } else if (result.response.length > 0) {
        stdout.write(`assistant> ${result.response}\n`)
      }

      if (result.status === 'failed') {
        const message = runtime.lastError()
        if (message !== undefined) stdout.write(`error: ${message}\n`)
      } else if (result.status !== 'completed' && !shuttingDown) {
        stdout.write(`[turn status: ${result.status}]\n`)
      }
    } catch (error) {
      if (streamed) stdout.write('\n')
      if (!shuttingDown) {
        const message = error instanceof Error ? error.message : String(error)
        stdout.write(`error: ${message}\n`)
      }
    }

    if (!shuttingDown) rl.prompt()
  }

  if (shuttingDown) await runtime.whenIdle()
  rl.close()
  if (shuttingDown) stdout.write('\n')
  stdout.write('bye\n')
}
