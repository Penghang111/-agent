/**
 * Environment variable declarations.
 *
 * Values are injected at startup by Node's built-in
 * `--env-file-if-exists=.env` (Node >= 22.9). This file only declares the
 * shape of the variables; it never reads or defaults them.
 */

declare global {
  namespace NodeJS {
    interface ProcessEnv {
      readonly DEEPSEEK_API_KEY?: string
      readonly DEEPSEEK_MODEL?: string
      readonly DEEPSEEK_BASE_URL?: string
      readonly OPENAI_API_KEY?: string
      readonly TAVILY_API_KEY?: string
      /** Optional Firecrawl API key; anonymous endpoint works without it. */
      readonly FIRECRAWL_API_KEY?: string
      /** Optional Harness Bench model override; normal runs use GET /models. */
      readonly DSH_BENCH_MODEL?: string
      /** Set to "1" to write per-task bench timing logs to stderr-adjacent JSONL. */
      readonly DSH_BENCH_DEBUG?: string
      /** Directory for bench debug logs; defaults to the task working directory. */
      readonly DSH_BENCH_DEBUG_DIR?: string
    }
  }
}

export {}
