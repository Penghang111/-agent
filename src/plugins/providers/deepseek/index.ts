/**
 * DeepSeek provider plugin entry.
 *
 * Usage:
 *   createDeepSeekAdapter({ model: 'deepseek-chat' })
 */

export {
  createDeepSeekAdapter,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
} from './adapter'
export type { DeepSeekAdapterOptions } from './adapter'
export {
  createDeepSeekSseState,
  flushDeepSeekSse,
  parseDeepSeekSseFragment,
  parseDeepSeekSseText,
} from './sse'
export type {
  DeepSeekSseParseResult,
  DeepSeekSseState,
  DeepSeekToolCallDelta,
} from './sse'
