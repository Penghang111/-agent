/**
 * One-shot prompt mode.
 *
 * Only the final answer goes to stdout; diagnostics go to stderr. Trace data is
 * written by the entry point and the runtime, never mixed into stdout.
 */

import { stderr, stdout } from 'node:process'
import type { AppRuntime } from './runtime'

/** Run one prompt and return a process exit code. */
export async function runOnce(runtime: AppRuntime, text: string): Promise<number> {
  try {
    const result = await runtime.agent.run(text)
    if (result.status === 'completed') {
      if (result.response.length > 0) stdout.write(`${result.response}\n`)
      return 0
    }

    const message = runtime.lastError() ?? `turn status: ${result.status}`
    stderr.write(`error: ${message}\n`)
    return 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    stderr.write(`error: ${message}\n`)
    return 1
  }
}
