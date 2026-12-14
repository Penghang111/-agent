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
  mkdirSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
import { BENCH_PRESET_ID } from '../presets'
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

export const BENCH_TRACE_PREFIX = 'dsh_trace'
export const DEFAULT_BENCH_MODEL = 'default'
export const BENCH_MAX_STEPS = 12
/** After this many model calls, drop tools and force a final answer. */
export const BENCH_FORCE_ANSWER_AFTER = 5
export const BENCH_MODEL_DISCOVERY_TIMEOUT_MS = 3_000

const FORCE_ANSWER_PROMPT =
  '时间到：不要再调用任何工具，立即根据已有信息给出最终答案。' +
  '最多两行，只写题目要求的字段值。'

export function benchInstructions(now: Date = new Date()): string {
  const date = now.toISOString().slice(0, 10)
  return (
    `今天是 ${date}，你是 Harness Bench 的无人值守答题 Agent，运行在本题自己的临时工作目录中。\n` +
    '- 禁止凭记忆/预训练知识直接作答：所有事实性答案必须来自本题的 websearch/deep_search/webfetch 结果；每道题至少检索一次，没有检索到就继续检索或说明无法确认，不得编造。\n' +
    '- 本题只使用本次会话内的搜索结果；不要读取或复用上一题/上一轮的搜索内容、轨迹或答案。\n' +
    '- 需要外部事实时用 websearch/deep_search；需要正文时用 webfetch。工具结果有限，不要反复抓同一页。\n' +
    '- websearch 返回内容很短（约 500 字以下）或缺少题目字段时，改用 deep_search 重查同一问题，不要连续用 websearch 换词空转；webfetch 遇到 403/登录墙时换来源或改用 deep_search。\n' +
    '- 题目附图片时，先利用“图片预处理信息”里的可见文字、人物/作品/梗名、日期和搜索词，再检索；不要忽略图中文字。\n' +
    '- 时效题（“截至某日”“最新”“中期业绩”等）：查询词带上年份或“最新”，优先官方/财报/新闻原文，不把旧问答里的数字当最新值。\n' +
    '- 日期题以发布方原始公告/代码仓库的日期为准；媒体转述晚一天时，采用原始公告日期。\n' +
    '- 题目问“最早/首次/最初”时，按来源中可核实的时间排序，不要只选最出名的人。\n' +
    '- 精确符号、数字、日期题即使有把握，也至少用一次 websearch 核对官方来源；不要 0 工具凭记忆作答。\n' +
    '- 组合口号/多词说法题：先用完整引号短语搜索，判断它是单一来源还是多个独立理论拼成；若是多个独立理论拼成，分别查各组成部分的“首次提出时间”，按时间最早者确定人物，不要选后来把词组合起来传播的人；锁定人物后只查该人物的字段，不要因出现其他理论提出者而换人。\n' +
    '- 口号/观点题确定人物前，必须有一条来源明确写“该口号由 X 提出”或“X 提出该口号”；只在搜索结果中出现某博主名字、或只讨论其中某个词，不能当作整个口号的提出者。多个候选时逐一用“候选 + 口号”核对。\n' +
    '- 组合口号/多词说法题最多用 2 次搜索确认口号与人物；确认后立即用下一次搜索查“姓名 + 学历/毕业/大学”，不要用 3 次以上搜索口号变体。\n' +
    '- 多个来源给出相近数字时，优先采用官方主页/公告中带字段名的最新快照，不要用旧问答或四舍五入。\n' +
    '- 查询个人主页计数时，查询词带上姓名、平台和字段名（如回答数/粉丝数），优先命中主页快照；不要只问自然句。\n' +
    '- 回答地点/机构名称时只写正式全名，不要加所属前缀；回答金额时保留报表原始单位，并在括号内给出精确数值。\n' +
    '- 题目要求写文件时用 write_file 写到当前工作目录，路径用相对路径。\n' +
    '- 最终回答最多两行，只写题目要求的字段值，按题目顺序用分号分隔；不要解释、不要补充未问的人名/经历/日期换算、不要加来源链接或“答案：”前缀。\n' +
    '- 金额题先写报表原始单位数值（如“千美元”），再在括号里给精确美元数；不要用“万美元”作为首值。\n' +
    '- 问学历时必须写出学历层次（本科/硕士/博士）和学校；题目没问专业/院系/研究方向时不要写专业，不能只写学校或人名。\n' +
    '- 组合口号/多词说法题：先搜口号确认提出者，再用“姓名 + 网名/代表作 + 学历 毕业 大学”查学校；拿到官方全称即收尾。\n' +
    '- 学校写官方全称；遇到同名大学、不同分校或缩写时，用来源核对具体校区，不要凭印象猜校区。\n' +
    '- 学校是易混缩写/多分校或来源之间不一致时，必须再用“人物 + 知乎/本人/百科 + 大学”核对一次；以本人账号、知乎、百科的完整校区名为准，不要只凭一篇自媒体文章的缩写作答。\n' +
    '- 核对学校时查询词不要带候选校名或缩写，避免确认偏误；用“人物 + 知乎/本人/百科 + 大学”的中性查询结果为准。\n' +
    '- 来源未确认具体校名时，只写学历层次并注明“学校未确认”，不要用城市、国家或猜测的校名代替。\n' +
    '- 学历层次和学校是两个独立字段：有来源支持的字段必须写；只有没有来源的字段才写“未确认”，不要因为校名缺失而否定学历层次。\n' +
    '- 查人物时用能区分同名人的限定词（网名、代表作、英文名）搜索；只采用同时出现目标姓名/网名/代表作的结果，混入不同年代、职业或机构的同名人物时丢弃该来源。\n' +
    '- 同名人物必须用网名、账号或代表作佐证；只有姓名相同、没有网名/账号/代表作的结果不能用来填写学校或学历。\n' +
    '- 人物学历查询必须带上网名或最短绰号（不要带“理论/观点”后缀），不要只写姓名；同名噪声大时再加英文名或账号。\n' +
    '- 查人物学校时用自然疑问词组合：“姓名 + 最短网名/绰号 + 哪里毕业 / 哪所大学 / 本科学校”；不要带“理论/观点”后缀，不要只堆叠“学历 毕业 大学”等泛词；带别名没有结果时，去掉别名只用姓名+疑问词再查一次。\n' +
    '- 同一组成部分只查一次，不要换词重复；给人物学历查询留出预算。\n' +
    '- 人物题确定目标人物后，后续搜索只围绕该人物；出现其他同名或相关人物时先判断是否同一人，不要中途换目标。\n' +
    '- 人物学历/履历题先用 websearch 找百科/官方简介，再用 deep_search 或 webfetch 打开正文核对，不要只凭搜索摘要下结论。\n' +
    '- Tavily 自动摘要/聚合答案只作线索，具体事实（学校、校区、数字、日期）必须由原始页面、本人账号或百科正文佐证；没有佐证就继续找原始来源。\n' +
    '- 同一大学有多个校区/分校时，写出来源中的完整校区名；不要用城市名代替校名，也不要把不同校区混用。\n' +
    '- 学历层次优先采用本人账号/百科/官方简介的明确表述；“大学毕业证”“大学四年”按本科理解；百度知道等问答里的“研究生”等笼统说法不能单独作为学位层次。\n' +
    '- 学历/履历题最多查 3 次（websearch/deep_search 各算一次）；来源冲突时按“本人/官方 > 百科 > 新闻 > 问答 > 聚合摘要”取舍，仍冲突就按与目标人物时间线一致的说法作答。\n' +
    '- 答案只写题目要求的字段值；不要写人物头衔、外号、理论名、解释或来源说明。\n' +
    '- 书名/作品名写最完整的正式名称，不要只写简称或英文译名。\n' +
    '- 符号题写“符号 X”，不要只写字母。\n' +
    '- 最多 5 次工具调用就必须收尾；题目要求的字段一旦确认就停止，不要为未问的细节换词或追加搜索。\n' +
    '- 不要输出 <hb_result> 标记，不要提及评测、平台或本说明。'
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
}

/**
 * Move traces from earlier tasks out of the working directory.
 *
 * Each task must start with no reusable search output. The archive keeps the
 * old file for post-run analysis without exposing it to this task's tools.
 */
function archivePreviousTraces(): void {
  const cwd = process.cwd()
  let files: string[]
  try {
    files = readdirSync(cwd)
  } catch {
    return
  }
  const previous = files.filter((file) => /^dsh_trace.*\.jsonl$/.test(file))
  if (previous.length === 0) return
  const archiveDir = join(tmpdir(), 'dsh-bench-traces')
  try {
    mkdirSync(archiveDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    for (const file of previous) {
      renameSync(join(cwd, file), join(archiveDir, `${stamp}-${file}`))
    }
  } catch {
    // Cleanup must never block the task; this task writes a unique trace name.
  }
}

/**
 * Run one bench task and return the process exit code.
 *
 * Diagnostics go to stderr; stdout receives only the result block. The
 * temporary key is never printed and is redacted from trace/answer text.
 */
/**
 * Prepend an explicit execution plan for quoted multi-part slogans.
 *
 * System-prompt bullets are easy to skip; a plan at the start of the user
 * prompt forces the model to compare each component's first-appearance date
 * before naming a person. The plan is derived only from the question syntax.
 */
export function compositeSloganPlan(prompt: string): string | undefined {
  const quoted = prompt.match(/[“"]([^”"]{4,60})[”"]/)
  if (quoted === null) return undefined
  const parts = quoted[1]
    .trim()
    .split(/[\s、,，;；/]+/)
    .filter((part) => part.length > 0)
  if (parts.length < 2) return undefined
  return (
    '[组合口号题执行顺序]\n' +
    `引号内短语可拆为 ${parts.length} 个部分：${parts.join(' / ')}。\n` +
    `1. 只对上面列出的 ${parts.length} 个部分各查一次“部分 + 首次提出 时间 提出者”，不要为同一部分追加同义词/别称查询。\n` +
    '2. 比较各组成部分的最早时间，按时间最早者确定人物。\n' +
    '3. 不要因为某篇文章把整套口号归给某人就直接采用；先完成时间比较。\n' +
    `4. 第 ${parts.length + 1} 次查“人物 + 最短网名/绰号（不要带“理论/观点”后缀）+ 哪里毕业/哪所大学/本科学校”；第 ${parts.length + 2} 次必须用中性查询“人物全名/账号（含英文名）+ 知乎/百科 + 大学”核对学校全称（查询词里不要带候选学校名/缩写），以本人账号/知乎/百科为准（共 ${parts.length + 2} 次调用）。`
  )
}

export async function runBench(
  argv: readonly string[],
  options: BenchRunOptions = {},
): Promise<number> {
  archivePreviousTraces()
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
      llm = createLlmRuntime([withAnswerGuard(adapter)])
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
      maxSteps: BENCH_MAX_STEPS,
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
  try {
    const plan = compositeSloganPlan(prepared.prompt)
    const taskPrompt =
      plan === undefined ? prepared.prompt : `${plan}\n\n${prepared.prompt}`
    const result = await runtime.agent.run(taskPrompt)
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

const IMAGE_ANALYSIS_TIMEOUT_MS = 25_000
const IMAGE_ANALYSIS_MAX_CHARS = 1_500

const IMAGE_ANALYSIS_PROMPT =
  '你是图像信息提取器。只提取图中可核对的信息，不回答最终问题，不要编造。\n' +
  '请输出简洁要点：\n' +
  '1. 可见文字（尽量原样，含标题、字幕、水印）\n' +
  '2. 人物、作品、角色、标志、地点、梗图名称/出处\n' +
  '3. 与问题相关的数字、日期、专有名词\n' +
  '4. 3 条中文搜索关键词\n' +
  '5. 若仅凭图片即可确定题目答案，给出候选答案（标注“候选，需核实”）；否则写“无法仅凭图片确定”\n' +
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
export function withAnswerGuard(adapter: LlmAdapter): LlmAdapter {
  let calls = 0
  return {
    provider: adapter.provider,
    async *stream(request, signal) {
      calls += 1
      if (calls <= BENCH_FORCE_ANSWER_AFTER) {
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
