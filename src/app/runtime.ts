/**
 * App-layer runtime composition.
 *
 * Owns the single Agent + Session pair, the LLM runtime and the websearch tool
 * registry. It exposes cancellation, idling and last-error helpers so both the
 * interactive and prompt modes share exactly the same assembly.
 */

import {
  createAgent,
  createEchoLlmAdapter,
  createLlmRuntime,
  createScope,
  createScriptedLlmAdapter,
  createSessionStore,
  createToolRegistry,
  getMessageText,
} from '../index'
import type {
  Agent,
  LlmRuntime,
  ScriptedTurnFactory,
  Session,
  SessionEvent,
  ToolRegistry,
} from '../index'
import { createDeepSeekAdapter } from '../plugins/providers/deepseek'
import { DEFAULT_PROVIDER, defaultModel } from './config'
import type { Config } from './config'
import { createObservingLlmAdapter } from './llm-observe'
import { getPreset } from './presets'
import type { Trace } from './trace'

/** Options kept for the existing test-facing `createChatAgent()` helper. */
export interface ChatOptions {
  readonly provider?: string
  readonly model?: string
  /** Inject a runtime for tests or a future real provider. */
  readonly llm?: LlmRuntime
  /** Receives each streamed text delta before the loop assembles the message. */
  readonly onDelta?: (delta: string) => void
}

export interface ChatHarness {
  readonly agent: Agent
  readonly session: Session
  readonly provider: string
  readonly model: string
}

export interface RuntimeHooks {
  readonly onDelta?: (delta: string) => void
  readonly llm?: LlmRuntime
  readonly trace?: Trace
  /** Durable events used to rebuild a topic's model context on switch/restart. */
  readonly seed?: readonly SessionEvent[]
  /** Override the default CLI instructions, e.g. for headless bench runs. */
  readonly instructions?: string
  /** Override the default step cap (8) for longer headless tasks. */
  readonly maxSteps?: number
  /** Sampling temperature; headless bench runs use 0 for reproducibility. */
  readonly temperature?: number
}

export interface AppRuntime extends ChatHarness {
  /** Tool registry assembled from the selected preset. */
  readonly tools: ToolRegistry
  cancel(reason?: string): void
  whenIdle(): Promise<void>
  /** Message from the most recent failed turn, if any. */
  lastError(): string | undefined
  /** Subscribe to live text deltas from the app-layer observer. */
  onDelta(listener: (delta: string) => void): () => void
  /** Trace file path, used by the TUI status bar. */
  readonly tracePath?: string
}

/**
 * Offline chat script.
 *
 * It reports the latest user message and the number of user messages in the
 * derived request, which makes multi-turn context visible without a network.
 */
export function createScriptedChatScript(): ScriptedTurnFactory {
  return (request, index) => {
    const userMessages = request.messages.filter((message) => message.role === 'user')
    const latest = userMessages.at(-1)
    const text = latest === undefined ? '' : getMessageText(latest)
    return {
      text: `[offline #${index + 1}] 收到「${text}」。当前上下文包含 ${userMessages.length} 条用户消息。`,
      finishReason: 'stop',
    }
  }
}

/**
 * Build the LLM runtime.
 *
 * Offline providers stay scripted/echo; `deepseek` is the live seam and reads
 * its key from the environment. A prebuilt runtime can still be injected.
 */
function createDefaultLlm(
  provider: string,
  model: string,
  onDelta: (delta: string) => void,
): LlmRuntime {
  if (provider === 'scripted') {
    return createLlmRuntime([
      createObservingLlmAdapter(
        createScriptedLlmAdapter(provider, createScriptedChatScript()),
        onDelta,
      ),
    ])
  }
  if (provider === 'echo') {
    return createLlmRuntime([
      createObservingLlmAdapter(createEchoLlmAdapter(provider), onDelta),
    ])
  }
  if (provider === 'deepseek') {
    const baseUrl = process.env.DEEPSEEK_BASE_URL?.trim()
    return createLlmRuntime([
      createObservingLlmAdapter(
        createDeepSeekAdapter({
          model,
          ...(baseUrl === undefined || baseUrl.length === 0 ? {} : { baseUrl }),
        }),
        onDelta,
      ),
    ])
  }
  throw new Error(`该 provider 尚未实现：${provider}`)
}

/** Assemble one Agent + one Session for either app mode. */
export function createRuntime(
  config: Config,
  hooks: RuntimeHooks = {},
): AppRuntime {
  const deltaListeners = new Set<(delta: string) => void>()
  if (hooks.onDelta !== undefined) deltaListeners.add(hooks.onDelta)
  const emitDelta = (delta: string): void => {
    for (const listener of deltaListeners) listener(delta)
  }

  const scope = createScope('chat', {
    metadata: { purpose: config.mode === 'prompt' ? 'prompt-cli' : 'interactive-cli' },
  })
  const preset = getPreset(config.preset ?? 'default')
  const tools = createToolRegistry()
  for (const createPlugin of preset.tools) {
    createPlugin().register(tools)
  }
  const llm =
    hooks.llm ?? createDefaultLlm(config.provider, config.model, emitDelta)
  const session = createSessionStore().create({
    title: config.mode === 'prompt' ? 'prompt run' : 'interactive chat',
    cwd: process.cwd(),
    ...(hooks.seed === undefined ? {} : { seed: hooks.seed }),
  })
  const agent = createAgent({
    name: 'CLI Agent',
    instructions:
      hooks.instructions ??
      'Answer the user concisely and keep context across turns.',
    provider: config.provider,
    model: config.model,
    llm,
    scope,
    tools,
    session,
    maxSteps: hooks.maxSteps ?? 8,
    ...(hooks.temperature === undefined
      ? {}
      : { temperature: hooks.temperature }),
    cwd: process.cwd(),
  })

  if (hooks.trace !== undefined) {
    session.onEvent((event) => {
      hooks.trace?.write('session/event', { type: event.type, seq: event.seq })
    })
  }

  return {
    agent,
    session,
    tools,
    provider: config.provider,
    model: config.model,
    cancel(reason = 'Agent cancelled') {
      agent.cancel(reason)
    },
    whenIdle() {
      return agent.whenIdle()
    },
    lastError() {
      return lastTurnErrorMessage(session)
    },
    onDelta(listener) {
      deltaListeners.add(listener)
      return () => {
        deltaListeners.delete(listener)
      }
    },
    ...(hooks.trace === undefined ? {} : { tracePath: hooks.trace.path }),
  }
}

/**
 * Compatibility helper for the existing offline CLI test, which imports from
 * `app/cli`. New app code should call `createRuntime()`.
 */
export function createChatAgent(options: ChatOptions = {}): ChatHarness {
  const provider = options.provider ?? DEFAULT_PROVIDER
  const config: Config = {
    mode: 'interactive',
    provider,
    model: options.model ?? defaultModel(provider),
  }
  return createRuntime(config, {
    ...(options.llm === undefined ? {} : { llm: options.llm }),
    ...(options.onDelta === undefined ? {} : { onDelta: options.onDelta }),
  })
}

function lastTurnErrorMessage(session: Session): string | undefined {
  for (let index = session.events.length - 1; index >= 0; index -= 1) {
    const event = session.events[index]
    if (event.type === 'turn/end' && event.data.reason.kind === 'error') {
      return event.data.reason.message ?? 'turn failed'
    }
  }
  return undefined
}
