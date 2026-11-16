/**
 * Interactive terminal chat.
 *
 * This is an app-layer composition of the existing core: one Session, one
 * Agent, and an adapter decorator that forwards text deltas to the terminal.
 * It does not add a second runtime or message-history path.
 */

import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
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
} from '../index'
import { createDeepSeekAdapter } from '../plugins/providers/deepseek'
import { createWebsearchTool } from '../plugins/tools/websearch'
import { createObservingLlmAdapter } from './llm-observe'

export interface ChatOptions {
  /** Provider name passed to the LLM runtime. Defaults to `scripted`. */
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

const DEFAULT_PROVIDER = 'scripted'

/**
 * Providers that need a real API key. Adapters are wired in W3; until then a
 * configured provider still stops at the "not implemented" branch below.
 */
const LIVE_PROVIDER_KEYS: Readonly<Record<string, string>> = {
  deepseek: 'DEEPSEEK_API_KEY',
  openai: 'OPENAI_API_KEY',
}

/** Return the missing key name for a live provider, or undefined if ready. */
function missingApiKey(provider: string): string | undefined {
  const key = LIVE_PROVIDER_KEYS[provider]
  if (key === undefined) return undefined
  const value = process.env[key]
  return value === undefined || value.trim().length === 0 ? key : undefined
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
 * its key from the environment. A prebuilt runtime can still be injected via
 * `ChatOptions.llm`.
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

/** Model default: `DEEPSEEK_MODEL` for DeepSeek, otherwise `<provider>-chat`. */
function defaultModel(provider: string): string {
  if (provider === 'deepseek') {
    const fromEnv = process.env.DEEPSEEK_MODEL?.trim()
    if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  }
  return `${provider}-chat`
}

/** Assemble one Agent + one Session; tests can inject a scripted runtime. */
export function createChatAgent(options: ChatOptions = {}): ChatHarness {
  const provider = options.provider ?? DEFAULT_PROVIDER
  const model = options.model ?? defaultModel(provider)
  const scope = createScope('chat', { metadata: { purpose: 'interactive-cli' } })
  const tools = createToolRegistry([createWebsearchTool()])
  const llm =
    options.llm ??
    createDefaultLlm(provider, model, options.onDelta ?? (() => undefined))
  const session = createSessionStore().create({
    title: 'interactive chat',
    cwd: process.cwd(),
  })
  const agent = createAgent({
    name: 'CLI Agent',
    instructions: 'Answer the user concisely and keep context across turns.',
    provider,
    model,
    llm,
    scope,
    tools,
    session,
    maxSteps: 8,
    cwd: process.cwd(),
  })

  return { agent, session, provider, model }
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

interface CliOptions {
  readonly provider?: string
  readonly model?: string
}

function parseArgs(argv: readonly string[]): CliOptions {
  let provider: string | undefined
  let model: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--provider') {
      provider = argv[index + 1]
      if (provider !== undefined) index += 1
    } else if (argument.startsWith('--provider=')) {
      provider = argument.slice('--provider='.length)
    } else if (argument === '--model') {
      model = argv[index + 1]
      if (model !== undefined) index += 1
    } else if (argument.startsWith('--model=')) {
      model = argument.slice('--model='.length)
    }
  }

  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
  }
}

/** Run the interactive loop. Exported so tests can avoid starting readline. */
export async function runChat(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv)
  const provider = options.provider ?? DEFAULT_PROVIDER

  const missingKey = missingApiKey(provider)
  if (missingKey !== undefined) {
    stdout.write(
      `缺少 ${missingKey}：live 模式需要真实 API key。` +
        '请先 cp .env.example .env 并填写，或通过环境变量注入后运行 npm run chat:live；' +
        '离线模式 npm run chat 不需要任何 key。\n',
    )
    process.exitCode = 1
    return
  }

  if (provider !== 'scripted' && provider !== 'echo' && provider !== 'deepseek') {
    stdout.write(`该 provider 尚未实现：${provider}\n`)
    process.exitCode = 1
    return
  }

  const rl = createInterface({
    input: stdin,
    output: stdout,
    terminal: process.stdin.isTTY === true,
  })

  let shuttingDown = false
  let streamed = false

  const onDelta = (delta: string): void => {
    if (!streamed) {
      stdout.write('assistant> ')
      streamed = true
    }
    stdout.write(delta)
  }

  const harness = createChatAgent({ ...options, onDelta })
  const { agent, session, model } = harness

  const shutdown = (): void => {
    if (shuttingDown) return
    shuttingDown = true
    agent.cancel('user interrupt')
    rl.close()
    process.exitCode = 130
  }

  rl.on('SIGINT', shutdown)

  stdout.write(`agent-harness chat (${provider}/${model})\n`)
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
      const result = await agent.run(text)
      if (streamed) {
        stdout.write('\n')
      } else if (result.response.length > 0) {
        stdout.write(`assistant> ${result.response}\n`)
      }

      if (result.status === 'failed') {
        const message = lastTurnErrorMessage(session)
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

  if (shuttingDown) await agent.whenIdle()
  rl.close()
  if (shuttingDown) stdout.write('\n')
  stdout.write('bye\n')
}

if (require.main === module) {
  void runChat().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`chat failed: ${message}`)
    process.exitCode = 1
  })
}
