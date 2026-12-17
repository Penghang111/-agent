// Optional diagnostics: log outgoing fetch URLs (no headers, bodies or answers)
// when DSH_BENCH_URL_LOG is set. Loaded from ./dsh only when explicitly enabled.
const fs = require('node:fs')

const logPath = process.env.DSH_BENCH_URL_LOG
if (logPath) {
  const originalFetch = globalThis.fetch
  if (typeof originalFetch === 'function') {
    globalThis.fetch = async function loggedFetch(input, init) {
      const url =
        typeof input === 'string'
          ? input
          : input && typeof input === 'object' && 'url' in input
            ? String(input.url)
            : String(input)
      try {
        fs.appendFileSync(logPath, `${Date.now()} ${url.slice(0, 500)}\n`)
      } catch {
        // Logging must never break the request.
      }
      return originalFetch.call(this, input, init)
    }
  }
}
