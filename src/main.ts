/**
 * Thin entry point. All app behavior lives in `src/app/`.
 */

import { stderr } from 'node:process'
import { main } from './app'

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  stderr.write(`dsh failed: ${message}\n`)
  process.exitCode = 1
})
