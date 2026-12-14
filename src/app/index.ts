/**
 * App entry point.
 *
 * `parseArgs()` / `resolveConfig()` finish all validation before any readline or
 * provider adapter is created. Both prompt and interactive modes then share the
 * same `createRuntime()` assembly.
 */

import { stderr, stdout } from 'node:process'
import { isBenchInvocation, runBench } from './bench'
import { ConfigError, parseArgs, resolveConfig } from './config'
import type { Config } from './config'
import { runOnce } from './prompt'
import { createRuntime } from './runtime'
import { startTui } from './tui'
import { createTrace } from './trace'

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
  --preset <id>         Capability preset (default: default)
  --config <path>       Config file path (must exist)
  -h, --help            Show this help

Harness Bench (headless, invoked by Runner):
  dsh --baseurl <url> --key <key> prompt "<text>"
`

/** Entry point used by `src/main.ts` and the `dsh` launcher. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  if (isBenchInvocation(argv)) {
    process.exitCode = await runBench(argv)
    return
  }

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

    const runtime = createRuntime(config, { trace })
    await startTui(runtime, {
      createRuntime: (seed) =>
        createRuntime(config, {
          trace,
          ...(seed === undefined ? {} : { seed }),
        }),
    })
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
