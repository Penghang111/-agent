/**
 * Compatibility shim.
 *
 * The implementation moved to `app/config.ts`, `app/runtime.ts`,
 * `app/prompt.ts`, `app/trace.ts` and `app/index.ts`. The existing offline CLI
 * test imports `createChatAgent` from this path, so this file only re-exports.
 * It can be removed once that test is migrated.
 */

export { createChatAgent, createScriptedChatScript } from './runtime'
export type { ChatHarness, ChatOptions } from './runtime'
