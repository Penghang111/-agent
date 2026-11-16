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
    }
  }
}

export {}
