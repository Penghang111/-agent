/**
 * Harness Bench headless mode.
 *
 * Implements the protocol from <https://bench.ainami.tech:3071/#docs/agent>:
 * the Runner starts this program with `--baseurl`, `--key` and a `prompt`
 * string. The agent runs once, writes a JSONL trace, prints exactly one
 * `<hb_result>` block on stdout and exits 0. No TUI, stdin or confirmation.
 */

import {
  appendFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import {
  createLlmMessage,
  createLlmRuntime,
  getMessageText,
  getToolResults,
} from '../../index'
import type {
  LlmAdapter,
  LlmRequest,
  LlmRuntime,
  SessionEvent,
} from '../../index'
import { createDeepSeekAdapter } from '../../plugins/providers/deepseek'
import type { Config } from '../config'
import { BENCH_PRESET_ID, setBenchPageFetchAllowed } from '../presets'
import { createRuntime } from '../runtime'
import type { AppRuntime } from '../runtime'
import { parseBenchArgs } from './args'
import type { BenchArguments } from './args'
import { collectBenchOutputs, formatBenchResult } from './result'
import {
  attachmentRedactions,
  buildBenchTrace,
  redactAttachmentUrls,
  redactPromptForTrace,
  redactSecret,
  serializeBenchTrace,
} from './trace'
import type { BenchTraceRecord } from './trace'
import { benchInstructions, FORCE_ANSWER_PROMPT } from './instructions'

export { isBenchInvocation, parseBenchArgs } from './args'
export type { BenchArguments } from './args'
export { collectBenchOutputs, formatBenchResult } from './result'
export type { BenchOutput, BenchResult } from './result'
export {
  buildBenchTrace,
  redactPromptForTrace,
  redactSecret,
  serializeBenchTrace,
} from './trace'
export type { BenchTraceRecord, BenchTraceRole } from './trace'
export { benchInstructions, FORCE_ANSWER_PROMPT } from './instructions'

export const BENCH_TRACE_PREFIX = 'dsh_trace'
export const DEFAULT_BENCH_MODEL = 'default'
export const BENCH_MAX_STEPS = 12
/** After this many model calls, drop tools and force a final answer. */
export const BENCH_FORCE_ANSWER_AFTER = 6
export const BENCH_MODEL_DISCOVERY_TIMEOUT_MS = 3_000

/** True when the task explicitly asks for a page-fetch tool. */
export function promptRequestsPageFetch(prompt: string): boolean {
  return /网页抓取工具|抓取工具|webfetch|打开原文/.test(prompt)
}

const RESEARCH_TOOLS = new Set(['websearch', 'deep_search', 'webfetch'])
export const RESEARCH_REQUIRED_PROMPT =
  '禁止凭记忆作答。请先使用检索工具检索本题，再根据检索结果给出最终答案。'

/** True when the session contains at least one research-tool call. */
export function usedResearchTools(events: readonly SessionEvent[]): boolean {
  return events.some(
    (event) => event.type === 'tool/call' && RESEARCH_TOOLS.has(event.data.name),
  )
}

export interface BenchRunOptions {
  readonly env?: NodeJS.ProcessEnv
  /** Injected runtime for offline tests; skips model discovery and the adapter. */
  readonly llm?: LlmRuntime
  /** Injected image pre-analysis for tests; defaults to one vision call. */
  readonly analyzeImages?: (prompt: string) => Promise<string | undefined>
  readonly stdout?: (text: string) => void
  readonly stderr?: (text: string) => void
  /** Require at least one research-tool call before accepting an answer. */
  readonly requireResearch?: boolean
}

/**
 * Delete traces from earlier tasks before this task starts.
 *
 * No historical answer or trace is kept: the Runner reads the current task's
 * trace while the process is alive, and the next task removes it before
 * starting. Cleanup must never block the current task.
 */
function clearPreviousTraces(): void {
  const cwd = process.cwd()
  let files: string[]
  try {
    files = readdirSync(cwd)
  } catch {
    return
  }
  for (const file of files) {
    if (!/^dsh_trace.*\.jsonl$/.test(file)) continue
    try {
      unlinkSync(resolve(cwd, file))
    } catch {
      // Ignore unlink failures; this task writes a unique trace name.
    }
  }
}

/**
 * Run one bench task and return the process exit code.
 *
 * Diagnostics go to stderr; stdout receives only the result block. The
 * temporary key is never printed and is redacted from trace/answer text.
 */
export async function runBench(
  argv: readonly string[],
  options: BenchRunOptions = {},
): Promise<number> {
  clearPreviousTraces()
  const out = options.stdout ?? ((text: string) => process.stdout.write(text))
  const err = options.stderr ?? ((text: string) => process.stderr.write(text))
  const env = options.env ?? process.env

  let args: BenchArguments
  try {
    args = parseBenchArgs(argv)
  } catch (error) {
    err(`bench: ${redactSecret(errorMessage(error), secretFromArgv(argv))}\n`)
    return 1
  }

  const pageFetchRequested = promptRequestsPageFetch(args.prompt)
  setBenchPageFetchAllowed(pageFetchRequested)

  const model =
    options.llm === undefined
      ? await resolveBenchModel(args.baseUrl, args.apiKey, env)
      : env.DSH_BENCH_MODEL?.trim() || 'injected'

  let adapter: LlmAdapter | undefined
  let llm: LlmRuntime
  if (options.llm !== undefined) {
    llm = options.llm
  } else {
    try {
      adapter = createDeepSeekAdapter({
        apiKey: args.apiKey,
        baseUrl: args.baseUrl,
        model,
        includeImageAttachments: true,
        forceNonStreaming: true,
      })
      llm = createLlmRuntime([
        withAnswerGuard(
          adapter,
          pageFetchRequested
            ? { maxCalls: 3, maxDurationMs: 20_000 }
            : { maxDurationMs: 150_000 },
        ),
      ])
    } catch (error) {
      err(`bench: ${redactSecret(errorMessage(error), args.apiKey)}\n`)
      return 1
    }
  }

  const prepared = await prepareBenchPrompt(args, adapter, model, options, err)

  let runtime: AppRuntime
  try {
    const config: Config = {
      mode: 'prompt',
      provider: 'deepseek',
      model,
      preset: BENCH_PRESET_ID,
    }
    runtime = createRuntime(config, {
      llm,
      instructions: benchInstructions(),
      maxSteps: pageFetchRequested ? 5 : BENCH_MAX_STEPS,
      temperature: 0,
    })
  } catch (error) {
    err(`bench: ${redactSecret(errorMessage(error), args.apiKey)}\n`)
    return 1
  }

  const debug = createBenchDebug(
    env,
    runtime,
    args.apiKey,
    prepared,
    args.prompt,
  )
  let status: string
  let answer = ''
  const requireResearch = options.requireResearch ?? true
  try {
    let result = await runtime.agent.run(prepared.prompt)
    if (requireResearch && !usedResearchTools(runtime.session.events)) {
      err('bench: 本题未调用检索工具，按禁止记忆规则要求重新检索\n')
      result = await runtime.agent.run(RESEARCH_REQUIRED_PROMPT)
      if (!usedResearchTools(runtime.session.events)) {
        throw new Error('未调用检索工具，拒绝提交凭记忆生成的答案')
      }
    }
    status = result.status
    answer = sanitizeAnswer(result.response, args.apiKey)
  } catch (error) {
    status = 'error'
    const message = redactSecret(errorMessage(error), args.apiKey)
    debug.log('run/error', { message })
    err(`bench: ${message}\n`)
  } finally {
    debug.log('bench/answer', { answer: answer.slice(0, 1_200) })
    debug.stop()
  }

  // One file per task: the Runner starts a new process for each question, so
  // a unique name keeps earlier traces available for post-run analysis.
  const tracePath = resolve(
    process.cwd(),
    `${BENCH_TRACE_PREFIX}_${Date.now()}_${process.pid}.jsonl`,
  )
  try {
    writeFileSync(
      tracePath,
      serializeBenchTrace(buildTrace(runtime.session.events, args)),
      'utf8',
    )
  } catch (error) {
    err(`bench: 无法写入轨迹 ${tracePath}: ${redactSecret(errorMessage(error), args.apiKey)}\n`)
    return 1
  }

  if (status !== 'completed') {
    const detail = runtime.lastError() ?? `turn status: ${status}`
    err(`bench: ${redactSecret(detail, args.apiKey)}\n`)
    return 1
  }

  const outputs = collectBenchOutputs(runtime.session.events, process.cwd())
  out(formatBenchResult({ answer, outputs, trace: tracePath }))
  return 0
}

const IMAGE_ANALYSIS_TIMEOUT_MS = 20_000
const IMAGE_ANALYSIS_MAX_CHARS = 1_500

const IMAGE_ANALYSIS_PROMPT =
  '你是图像信息提取器。只提取图中可核对的信息，不回答最终问题，不要编造。\n' +
  '请输出简洁要点：\n' +
  '1. 可见文字（尽量原样，含标题、字幕、水印）\n' +
  '2. 人物、作品、角色、标志、地点、梗图名称/出处\n' +
  '3. 图中的数字、日期、专有名词\n' +
  '看不到的项目写“未识别”。'

interface PreparedPrompt {
  readonly prompt: string
  readonly analysis?: string
}

/**
 * Convert attachments to text once, then run the main agent on text only.
 *
 * The platform's vision endpoint only supports non-streaming, and re-sending an
 * image on every step is slow and token-heavy. One extraction call gives the
 * main loop OCR text/entities/meme clues plus search keywords, after which the
 * normal text streaming path is used.
 */
async function prepareBenchPrompt(
  args: BenchArguments,
  adapter: LlmAdapter | undefined,
  model: string,
  options: BenchRunOptions,
  err: (text: string) => void,
): Promise<PreparedPrompt> {
  if (attachmentRedactions(args.prompt).size === 0) {
    return { prompt: args.prompt }
  }

  const analyzer =
    options.analyzeImages ??
    (adapter === undefined
      ? undefined
      : (prompt: string) => analyzeImageWithAdapter(adapter, model, prompt))

  if (analyzer === undefined) return { prompt: args.prompt }

  let analysis: string | undefined
  try {
    analysis = await analyzer(args.prompt)
  } catch (error) {
    err(
      `bench: 图片预处理失败，回退原图请求: ` +
        `${redactSecret(errorMessage(error), args.apiKey)}\n`,
    )
  }

  if (analysis === undefined || analysis.trim().length === 0) {
    return { prompt: args.prompt }
  }

  const cleaned = redactAttachmentUrls(analysis, args.prompt, args.apiKey)
    .trim()
    .slice(0, IMAGE_ANALYSIS_MAX_CHARS)
  const textPrompt = redactPromptForTrace(args.prompt, args.apiKey)
  return {
    prompt: `${textPrompt}\n\n[图片预处理信息，仅供参考]\n${cleaned}`,
    analysis: cleaned,
  }
}

/**
 * Stop a looping task before maxSteps drops the turn without an answer.
 *
 * After BENCH_FORCE_ANSWER_AFTER model calls, tools are removed and a final
 * user instruction is appended so the next call can only produce text.
 */
export interface AnswerGuardOptions {
  readonly maxCalls?: number
  readonly maxDurationMs?: number
}

export function withAnswerGuard(
  adapter: LlmAdapter,
  options: AnswerGuardOptions = {},
): LlmAdapter {
  const maxCalls = options.maxCalls ?? BENCH_FORCE_ANSWER_AFTER
  const maxDurationMs = options.maxDurationMs ?? Number.POSITIVE_INFINITY
  let calls = 0
  let startedAt: number | undefined
  return {
    provider: adapter.provider,
    async *stream(request, signal) {
      calls += 1
      if (startedAt === undefined) startedAt = Date.now()
      const expired = Date.now() - startedAt > maxDurationMs
      if (calls <= maxCalls && !expired) {
        yield* adapter.stream(request, signal)
        return
      }
      const forced: LlmRequest = {
        ...request,
        tools: [],
        messages: [
          ...request.messages,
          createLlmMessage('user', FORCE_ANSWER_PROMPT),
        ],
      }
      yield* adapter.stream(forced, signal)
    },
  }
}

async function analyzeImageWithAdapter(
  adapter: LlmAdapter,
  model: string,
  prompt: string,
): Promise<string | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    IMAGE_ANALYSIS_TIMEOUT_MS,
  )
  try {
    const request: LlmRequest = {
      model,
      messages: [
        createLlmMessage(
          'user',
          `${IMAGE_ANALYSIS_PROMPT}\n\n用户问题：\n${prompt}`,
        ),
      ],
      temperature: 0,
      maxTokens: 700,
    }
    let text = ''
    for await (const chunk of adapter.stream(request, controller.signal)) {
      if (chunk.type === 'text-delta') text += chunk.delta
      else if (chunk.type === 'error') throw new Error(chunk.error)
    }
    return text
  } finally {
    clearTimeout(timer)
  }
}

/** Prefer DSH_BENCH_MODEL, then the model advertised by `GET /models`. */
export async function resolveBenchModel(
  baseUrl: string,
  apiKey: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const override = env.DSH_BENCH_MODEL?.trim()
  if (override !== undefined && override.length > 0) return override

  const discovered = await discoverModel(baseUrl, apiKey)
  return discovered ?? DEFAULT_BENCH_MODEL
}

async function discoverModel(
  baseUrl: string,
  apiKey: string,
): Promise<string | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    BENCH_MODEL_DISCOVERY_TIMEOUT_MS,
  )
  try {
    const url = `${baseUrl.replace(/\/+$/, '')}/models`
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    })
    if (!response.ok) return undefined
    const payload: unknown = await response.json()
    return firstModelId(payload)
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function firstModelId(payload: unknown): string | undefined {
  if (Array.isArray(payload)) {
    for (const entry of payload) {
      const id = modelEntryId(entry)
      if (id !== undefined) return id
    }
    return undefined
  }
  if (!isRecord(payload)) return undefined

  for (const key of ['data', 'models'] as const) {
    const list = payload[key]
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      const id = modelEntryId(entry)
      if (id !== undefined) return id
    }
  }
  return undefined
}

function modelEntryId(entry: unknown): string | undefined {
  if (typeof entry === 'string' && entry.trim().length > 0) {
    return entry.trim()
  }
  if (!isRecord(entry)) return undefined
  for (const key of ['id', 'name', 'model'] as const) {
    const value = entry[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }
  return undefined
}

/** Keep the final answer free of the protocol markers the model was told not to emit. */
export function sanitizeAnswer(raw: string, secret: string): string {
  return redactSecret(raw, secret)
    .replace(/<\/?hb_result>/gi, '')
    .trim()
}

function buildTrace(
  events: readonly SessionEvent[],
  args: BenchArguments,
): BenchTraceRecord[] {
  const records = buildBenchTrace(events, {
    secret: args.apiKey,
    prompt: args.prompt,
  })
  if (records.length > 0) return records
  return [
    {
      seq: 0,
      turn: 1,
      time: Date.now(),
      role: 'user',
      content: redactPromptForTrace(args.prompt, args.apiKey),
    },
  ]
}

/**
 * Optional per-task debug log (`DSH_BENCH_DEBUG=1`).
 *
 * Records timings and sizes only: never prompt text, tool arguments or signed
 * attachment URLs. The Runner ignores this file; it exists to diagnose
 * per-task timeouts.
 */
interface BenchDebug {
  log(event: string, data?: Record<string, unknown>): void
  stop(): void
}

function createBenchDebug(
  env: NodeJS.ProcessEnv,
  runtime: AppRuntime,
  secret: string,
  prepared: PreparedPrompt,
  originalPrompt: string,
): BenchDebug {
  const noop: BenchDebug = { log: () => undefined, stop: () => undefined }
  if (env.DSH_BENCH_DEBUG !== '1') return noop

  const path = resolve(
    env.DSH_BENCH_DEBUG_DIR?.trim() || process.cwd(),
    `dsh_debug_${process.pid}.jsonl`,
  )
  const write = (event: string, data: Record<string, unknown> = {}): void => {
    try {
      appendFileSync(
        path,
        `${JSON.stringify({ time: Date.now(), event, ...data })}\n`,
        'utf8',
      )
    } catch {
      // Debug logging must never break a bench run.
    }
  }

  write('bench/start', {
    model: runtime.model,
    promptChars: prepared.prompt.length,
    prompt: redactPromptForTrace(originalPrompt, secret).slice(0, 800),
    imageAnalysisChars: prepared.analysis?.length ?? 0,
    ...(prepared.analysis === undefined
      ? {}
      : { imageAnalysis: prepared.analysis.slice(0, 600) }),
  })
  const unsubscribe = runtime.session.onEvent((event) => {
    switch (event.type) {
      case 'turn/start':
        write(event.type, { turn: event.data.turn })
        break
      case 'turn/end':
        write(event.type, {
          turn: event.data.turn,
          reason: event.data.reason.kind,
          ...(event.data.reason.message === undefined
            ? {}
            : {
                message: redactSecret(event.data.reason.message, secret),
              }),
        })
        break
      case 'step/start':
        write(event.type, {
          turn: event.data.turn,
          step: event.data.step,
        })
        break
      case 'assistant/message':
        write(event.type, {
          turn: event.data.turn,
          step: event.data.step,
          chars: getMessageText(event.data.message).length,
          finishReason: event.data.finishReason,
        })
        break
      case 'tool/call':
        write(event.type, {
          turn: event.data.turn,
          step: event.data.step,
          name: event.data.name,
          argumentsChars: event.data.arguments.length,
          arguments: redactAttachmentUrls(
            event.data.arguments,
            originalPrompt,
            secret,
          ).slice(0, 400),
        })
        break
      case 'tool/result': {
        const result = getToolResults(event.data.message)[0]
        write(event.type, {
          turn: event.data.turn,
          step: event.data.step,
          name: result?.name,
          isError: result?.isError === true,
          chars: result?.content.length ?? 0,
        })
        break
      }
      default:
        break
    }
  })

  return {
    log(event, data) {
      write(event, data)
    },
    stop() {
      unsubscribe()
      write('bench/end', {})
    },
  }
}

/** Best-effort key extraction for redacting parse errors. */
function secretFromArgv(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--key') {
      const value = argv[index + 1]
      return value !== undefined && value.length > 0 ? value : undefined
    }
    if (argument !== undefined && argument.startsWith('--key=')) {
      const value = argument.slice('--key='.length)
      return value.length > 0 ? value : undefined
    }
  }
  return undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
