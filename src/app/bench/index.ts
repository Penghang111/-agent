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
import {
  BENCH_PRECHECK_WEBFETCH_MAX_CALLS,
  BENCH_PRESET_ID,
  BENCH_WEBFETCH_MAX_CALLS,
  isBlockedBenchHost,
  setBenchImageAnalyzer,
  setBenchPageFetchLimit,
} from '../presets'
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
export const BENCH_FORCE_ANSWER_AFTER = 8
export const BENCH_MODEL_DISCOVERY_TIMEOUT_MS = 3_000

/** True when the prompt explicitly asks for a page-fetch tool (precheck). */
export function promptRequestsPageFetch(prompt: string): boolean {
  return /网页抓取工具|抓取工具|webfetch|打开原文/.test(prompt)
}

const RESEARCH_TOOLS = new Set([
  'websearch',
  'deep_search',
  'webfetch',
  'firecrawl',
  'analyze_image',
])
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
function clearPreviousTraces(env: NodeJS.ProcessEnv = process.env): void {
  // Opt-in analysis aid only: keeps every task trace of one run for reading
  // afterwards. Default behavior still deletes earlier traces per task.
  if (env.DSH_BENCH_KEEP_TRACES === '1') return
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

export interface PlatformModelCallStats {
  calls: number
  completed: number
  failed: number
}

/**
 * Observe every platform adapter stream so bench can refuse to submit a task
 * whose model calls never completed (the platform marks such a task as
 * "无 Token 消耗" / not using the platform token).
 */
export function trackPlatformModelCalls(adapter: LlmAdapter): {
  readonly adapter: LlmAdapter
  readonly stats: PlatformModelCallStats
} {
  const stats: PlatformModelCallStats = { calls: 0, completed: 0, failed: 0 }
  const tracked: LlmAdapter = {
    provider: adapter.provider,
    async *stream(request, signal) {
      stats.calls += 1
      let outcome: 'completed' | 'failed' | undefined
      let counted = false
      try {
        for await (const chunk of adapter.stream(request, signal)) {
          if (chunk.type === 'done' && outcome !== 'failed') outcome = 'completed'
          else if (chunk.type === 'error') outcome = 'failed'
          yield chunk
        }
      } catch (error) {
        if (!counted) {
          stats.failed += 1
          counted = true
        }
        throw error
      }
      if (!counted) {
        if (outcome === 'completed') stats.completed += 1
        else stats.failed += 1
      }
    },
  }
  return { adapter: tracked, stats }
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
  const out = options.stdout ?? ((text: string) => process.stdout.write(text))
  const err = options.stderr ?? ((text: string) => process.stderr.write(text))
  const env = options.env ?? process.env
  clearPreviousTraces(env)

  let args: BenchArguments
  try {
    args = parseBenchArgs(argv)
  } catch (error) {
    err(`bench: ${redactSecret(errorMessage(error), secretFromArgv(argv))}\n`)
    return 1
  }

  // Page-fetch requests get a shorter loop/precheck guard; all tasks may
  // still open a result page when the answer needs the original content.
  const pageFetchRequested = promptRequestsPageFetch(args.prompt)
  setBenchPageFetchLimit(
    pageFetchRequested
      ? BENCH_PRECHECK_WEBFETCH_MAX_CALLS
      : BENCH_WEBFETCH_MAX_CALLS,
  )

  const model =
    options.llm === undefined
      ? await resolveBenchModel(args.baseUrl, args.apiKey, env)
      : env.DSH_BENCH_MODEL?.trim() || 'injected'

  let adapter: LlmAdapter | undefined
  let platformCalls: PlatformModelCallStats | undefined
  let llm: LlmRuntime
  if (options.llm !== undefined) {
    llm = options.llm
    setBenchImageAnalyzer(undefined)
  } else {
    try {
      const runnerAdapter = createDeepSeekAdapter({
        apiKey: args.apiKey,
        baseUrl: args.baseUrl,
        model,
        includeImageAttachments: true,
        forceNonStreaming: true,
      })
      const tracked = trackPlatformModelCalls(runnerAdapter)
      platformCalls = tracked.stats
      const benchAdapter: LlmAdapter = tracked.adapter
      adapter = benchAdapter
      const imageCache: ImageAnalysisCache = {
        analyses: new Map<string, string>(),
        visionRequests: 0,
        wallMs: 0,
        failures: new Map<string, string>(),
      }
      setBenchImageAnalyzer((input, signal) =>
        analyzeImageUrlWithAdapter(
          benchAdapter,
          model,
          input,
          signal,
          imageCache,
        ),
      )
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
    if (status === 'completed' && answer.trim().length === 0) {
      // Some gateways occasionally return a 200 completion with empty content
      // and no tool calls. Re-ask with a clean, tool-free request built from
      // the original question + this task's tool evidence instead of emitting
      // an invalid <hb_result> with an empty answer.
      for (let recovery = 0; recovery < 2; recovery += 1) {
        err('bench: 模型返回空白最终答案，尝试重新收尾\n')
        if (adapter !== undefined) {
          try {
            answer = sanitizeAnswer(
              await recoverFinalAnswerWithAdapter(
                adapter,
                model,
                prepared.prompt,
                runtime.session.events,
                recovery,
              ),
              args.apiKey,
            )
          } catch (recoveryError) {
            debug.log('bench/recovery-error', {
              message: redactSecret(errorMessage(recoveryError), args.apiKey),
            })
          }
        }
        if (answer.trim().length > 0) break
        const retried = await runtime.agent.run(
          '请立即用非空文本给出最终答案，不要调用工具。若根据已有结果无法确认，请明确回答“无法确认”并简述依据。',
        )
        status = retried.status
        answer = sanitizeAnswer(retried.response, args.apiKey)
        if (status !== 'completed' || answer.trim().length > 0) break
      }
    }
    if (status === 'completed' && answer.trim().length === 0) {
      throw new Error('模型返回空白最终答案，已重试，拒绝提交空 answer')
    }
    if (platformCalls !== undefined && platformCalls.completed === 0) {
      throw new Error(
        `未完成任何平台模型调用，拒绝提交（calls=${platformCalls.calls}, failed=${platformCalls.failed}）`,
      )
    }
  } catch (error) {
    status = 'error'
    const message = redactSecret(errorMessage(error), args.apiKey)
    debug.log('run/error', { message })
    err(`bench: ${message}\n`)
  } finally {
    if (platformCalls !== undefined) {
      debug.log('bench/platform-calls', {
        calls: platformCalls.calls,
        completed: platformCalls.completed,
        failed: platformCalls.failed,
      })
    }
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

const IMAGE_ANALYSIS_TIMEOUT_MS = 60_000
const IMAGE_ANALYSIS_MAX_CHARS = 1_500
const IMAGE_ANALYSIS_MAX_TOKENS = 4_000

const IMAGE_ANALYSIS_PROMPT =
  '你是图像信息提取器。只提取图中可核对的信息，不回答最终问题，不要编造。\n' +
  '请简洁输出，并优先给出可数物体的总数：\n' +
  '1. 可数物体总数（如有）：逐一核对后明确写出总数，例如“骰子共 N 颗”\n' +
  '2. 可见文字（尽量原样，含标题、字幕、水印）\n' +
  '3. 人物、作品、角色、标志、地点、梗图名称/出处\n' +
  '4. 图中的数字、日期、专有名词\n' +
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
 * Clean final-answer recovery used when the main loop ends with empty text.
 *
 * Sends the original question plus a bounded digest of this task's own tool
 * results in a tools-free request (no tool-call history), so providers that
 * mishandle empty/tool-less continuations still return a usable answer.
 * The caller passes the tracked platform adapter, so usage stays attributed
 * to the same temporary key.
 */
async function recoverFinalAnswerWithAdapter(
  adapter: LlmAdapter,
  model: string,
  prompt: string,
  events: readonly SessionEvent[],
  attempt: number,
): Promise<string> {
  const evidence = collectToolEvidence(events)
  const instruction =
    attempt === 0
      ? '请根据下面本题检索到的证据，直接输出非空最终答案；不要调用工具。若证据不足，请明确回答“无法确认”并说明依据。回答尽量简洁。'
      : '请立即用一句话或简短文本给出最终答案，不要调用工具；无法确认就回答“无法确认”。'
  const userText =
    `${instruction}\n\n问题：\n${prompt.slice(0, 4000)}\n\n` +
    `本题工具结果摘录（可能截断）：\n${evidence.slice(0, attempt === 0 ? 12000 : 6000)}`
  let text = ''
  for await (const chunk of adapter.stream(
    {
      model,
      messages: [createLlmMessage('user', userText)],
      temperature: 0,
    },
    new AbortController().signal,
  )) {
    if (chunk.type === 'text-delta') text += chunk.delta
    else if (chunk.type === 'error') throw new Error(chunk.error)
  }
  return text.trim()
}

function collectToolEvidence(events: readonly SessionEvent[]): string {
  const entries: string[] = []
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    for (const block of getToolResults(event.data.message)) {
      const content = block.content.trim()
      if (content.length > 0) entries.push(content)
    }
  }
  const recent = entries.slice(-10)
  const parts: string[] = []
  for (let i = 0; i < recent.length; i += 1) {
    const content = recent[i] ?? ''
    parts.push(`[${i + 1}] ${content.slice(0, 1500)}`)
  }
  return parts.join('\n\n')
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
      maxTokens: IMAGE_ANALYSIS_MAX_TOKENS,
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

const IMAGE_URL_ANALYSIS_TIMEOUT_MS = 70_000
const IMAGE_URL_ANALYSIS_MAX_TOKENS = 4_096
const IMAGE_COMPACT_ANALYSIS_MAX_TOKENS = 3_000
const IMAGE_MAX_VISION_REQUESTS = 6
const IMAGE_TOTAL_ANALYSIS_MS = 140_000

export interface ImageAnalysisCache {
  /** image URL -> complete visible-content extraction from the first success. */
  readonly analyses: Map<string, string>
  /** Number of vision requests made in this task (bounded). */
  visionRequests?: number
  /** Wall-clock milliseconds spent in image analysis calls for this task. */
  wallMs?: number
  /** Cached terminal failures per image URL so repeated calls fail fast. */
  readonly failures?: Map<string, string>
}

/**
 * Vision read of one public image URL for the `analyze_image` tool.
 *
 * The image URL is sent to the platform vision model (image_url Markdown
 * attachment) so the platform fetches the image server-side. The agent never
 * connects to arbitrary image hosts; a direct local download could hit a bad
 * target certificate and abort the whole task under the Runner proxy. Results
 * and terminal failures are cached by canonical URL; vision requests and total
 * wall time per task are bounded.
 */
export async function analyzeImageUrlWithAdapter(
  adapter: LlmAdapter,
  model: string,
  input: { readonly url: string; readonly question: string },
  signal?: AbortSignal,
  cache?: ImageAnalysisCache,
): Promise<string> {
  const key = imageCacheKey(input.url)
  const cached = cache?.analyses.get(key)
  if (cached !== undefined && cached.trim().length > 0) return cached
  const failed = cache?.failures?.get(key)
  if (failed !== undefined) throw new Error(failed)

  const runVision = async (
    prompt: string,
    timeoutMs: number,
    maxTokens: number = IMAGE_URL_ANALYSIS_MAX_TOKENS,
  ): Promise<string> => {
    let effectiveTimeout = timeoutMs
    if (cache !== undefined) {
      const used = cache.visionRequests ?? 0
      if (used >= IMAGE_MAX_VISION_REQUESTS) {
        throw new Error('图片视觉调用次数已达上限，请根据已有信息作答')
      }
      const elapsed = cache.wallMs ?? 0
      const remaining = IMAGE_TOTAL_ANALYSIS_MS - elapsed
      if (remaining <= 0) {
        throw new Error('图片分析总时长已达上限，请根据已有信息作答')
      }
      // Do not start a platform model call that would be aborted almost
      // immediately: an interrupted platform request leaves token usage
      // incomplete ("用量未知").
      if (remaining < 15_000) {
        throw new Error('图片分析剩余时长不足，请根据已有信息作答')
      }
      effectiveTimeout = Math.min(timeoutMs, remaining)
      cache.visionRequests = used + 1
    }
    const startedAt = Date.now()
    try {
      return await callVisionModel(
        adapter,
        model,
        prompt,
        signal,
        effectiveTimeout,
        maxTokens,
      )
    } finally {
      if (cache !== undefined) {
        cache.wallMs = (cache.wallMs ?? 0) + (Date.now() - startedAt)
      }
    }
  }

  const errors: string[] = []
  if (isBlockedBenchHost(input.url)) {
    errors.push('目标域名已跳过')
  } else {
    try {
      const text = await runVision(
        buildImageAnalysisPrompt(input.question, input.url),
        IMAGE_URL_ANALYSIS_TIMEOUT_MS,
      )
      if (text.trim().length > 0) {
        cache?.analyses.set(key, text)
        return text
      }
      errors.push('图片读取：未返回可见信息')
    } catch (error) {
      if (signal?.aborted === true) throw error
      errors.push(`图片读取：${errorMessage(error)}`)
    }
    try {
      const compact = await runVision(
        buildCompactImageAnalysisPrompt(input.question, input.url),
        IMAGE_URL_ANALYSIS_TIMEOUT_MS,
        IMAGE_COMPACT_ANALYSIS_MAX_TOKENS,
      )
      if (compact.trim().length > 0) {
        cache?.analyses.set(key, compact)
        return compact
      }
      errors.push('图片读取（简洁重试）：未返回可见信息')
    } catch (error) {
      if (signal?.aborted === true) throw error
      errors.push(`图片读取（简洁重试）：${errorMessage(error)}`)
    }
  }

  const failure = `图片读取失败（${errors.join('；')}）`
  cache?.failures?.set(key, failure)
  throw new Error(failure)
}

function imageCacheKey(value: string): string {
  try {
    const parsed = new URL(value)
    parsed.hash = ''
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    const port = parsed.port.length > 0 ? `:${parsed.port}` : ''
    const scheme = parsed.protocol === 'http:' ? 'http' : 'https'
    return `${scheme}://${host}${port}${parsed.pathname}${parsed.search}`
  } catch {
    return value
  }
}

function buildCompactImageAnalysisPrompt(
  question: string,
  imageRef: string,
): string {
  const markdownUrl = imageRef
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\s/g, '%20')
  return (
    '只看图片中可见内容，直接回答下面的问题；若为图表，读取图例、坐标轴以及题目所问刻度处的曲线高低/数值，看不清就说明看不清，不要猜测。\n' +
    `问题：${question}\n\n` +
    `![图片](${markdownUrl})`
  )
}

function buildImageAnalysisPrompt(question: string, imageRef: string): string {
  const markdownUrl = imageRef
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\s/g, '%20')
  return (
    '你是图像信息提取器。只根据图中可见内容作答，不要猜测或补全。\n' +
    '请读取图中关键信息后回答用户问题：\n' +
    '- 图表：图例、坐标轴与刻度；列出可辨认的数据点/数值或各系列高低关系（同一张图之后可能被追问，保留关键数据）。\n' +
    '- 文字/表格/截图：原样提取相关文字、数字、实体。\n' +
    '看不清的明确说明看不清，直接给出可核对结论。\n' +
    `用户问题：${question}\n\n` +
    `![图片](${markdownUrl})`
  )
}

async function callVisionModel(
  adapter: LlmAdapter,
  model: string,
  prompt: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  maxTokens: number = IMAGE_URL_ANALYSIS_MAX_TOKENS,
): Promise<string> {
  const controller = new AbortController()
  const onAbort = (): void => controller.abort(signal?.reason)
  if (signal?.aborted === true) controller.abort(signal.reason)
  else signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(
    () => controller.abort(new Error('image analysis timed out')),
    timeoutMs,
  )
  try {
    const request: LlmRequest = {
      model,
      messages: [createLlmMessage('user', prompt)],
      temperature: 0,
      maxTokens,
    }
    let text = ''
    for await (const chunk of adapter.stream(request, controller.signal)) {
      if (chunk.type === 'text-delta') text += chunk.delta
      else if (chunk.type === 'error') throw new Error(chunk.error)
    }
    return text
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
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
