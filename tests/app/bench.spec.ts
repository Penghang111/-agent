/**
 * Offline Harness Bench tests: argv contract, trace projection, output
 * collection and a full runBench loop backed by a scripted model. No network,
 * no real credential.
 */

import assert from 'node:assert/strict'
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import test from 'node:test'
import {
  createLlmMessage,
  createLlmRuntime,
  createScriptedLlmAdapter,
  createToolResultMessage,
  createToolRegistry,
} from '../../src/index'
import type { LlmRequest, SessionEvent } from '../../src/index'
import {
  BENCH_FORCE_ANSWER_AFTER,
  benchInstructions,
  buildTaskPlan,
  collectBenchOutputs,
  compositeSloganPlan,
  exactFactPlan,
  formatBenchResult,
  isBenchInvocation,
  parseBenchArgs,
  personResearchPlan,
  promptRequestsPageFetch,
  resolveBenchModel,
  runBench,
  sanitizeAnswer,
  withAnswerGuard,
} from '../../src/app/bench'
import {
  buildBenchTrace,
  redactSecret,
  serializeBenchTrace,
} from '../../src/app/bench/trace'
import { getPreset } from '../../src/app/presets'

const SECRET = 'sk-bench-secret-123'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

void test('bench parser accepts the fixed six-token invocation and preserves the prompt', () => {
  const prompt = '第一行 带空格\n第二行 "引号" 与 附件'
  const parsed = parseBenchArgs([
    '--baseurl',
    'https://bench.example/v1',
    '--key',
    SECRET,
    'prompt',
    prompt,
  ])

  assert.deepEqual(parsed, {
    baseUrl: 'https://bench.example/v1',
    apiKey: SECRET,
    prompt,
  })
  assert.equal(isBenchInvocation(['--baseurl', 'https://x', '--key', 'k', 'prompt', 'p']), true)
  assert.equal(isBenchInvocation(['prompt', 'hello']), false)
  assert.equal(
    parseBenchArgs([
      '--baseurl',
      'https://bench.example/v1',
      '--key',
      SECRET,
      'prompt',
      '-5 与 3 的和是多少？',
    ]).prompt,
    '-5 与 3 的和是多少？',
  )

  assert.throws(
    () => parseBenchArgs(['--baseurl', 'https://bench.example/v1', 'prompt', 'hi']),
    /--key/,
  )
  assert.throws(
    () => parseBenchArgs(['--key', SECRET, 'prompt', 'hi']),
    /--baseurl/,
  )
  assert.throws(
    () => parseBenchArgs(['--baseurl', 'not-a-url', '--key', SECRET, 'prompt', 'hi']),
    /URL/,
  )
  assert.throws(
    () =>
      parseBenchArgs([
        '--baseurl',
        'https://bench.example/v1',
        '--key',
        SECRET,
        'prompt',
        '   ',
      ]),
    /提示词/,
  )
  assert.throws(
    () =>
      parseBenchArgs([
        '--baseurl',
        'https://bench.example/v1',
        '--key',
        SECRET,
        '--verbose',
        'prompt',
        'hi',
      ]),
    /未知参数/,
  )

  try {
    parseBenchArgs(['--baseurl', 'https://bench.example/v1', 'prompt', 'hi'])
    assert.fail('missing key must throw')
  } catch (error) {
    assert.equal(String(error).includes(SECRET), false)
  }
})

void test('bench trace maps system turn 0, merges tool call/result and redacts key', () => {
  const signed = 'https://example.org/invoice.png?signature=abc'
  const prompt = `核对附件。\n![附件 1](${signed})`
  const argumentsJson = JSON.stringify({
    path: 'answer.txt',
    content: `key=${SECRET}`,
    source: signed,
  })
  const events: SessionEvent[] = [
    {
      type: 'system/message',
      seq: 0,
      time: 1_000,
      data: {
        turn: 1,
        step: 1,
        message: createLlmMessage('system', 'system instruction'),
      },
    },
    {
      type: 'user/message',
      seq: 1,
      time: 1_010,
      data: {
        turn: 1,
        step: 1,
        message: createLlmMessage('user', prompt),
      },
    },
    {
      type: 'assistant/message',
      seq: 2,
      time: 1_020,
      data: {
        turn: 1,
        step: 1,
        message: createLlmMessage('assistant', [
          {
            type: 'tool-call',
            id: 'call_1',
            name: 'write_file',
            arguments: argumentsJson,
          },
        ]),
        finishReason: 'tool-call',
      },
    },
    {
      type: 'tool/call',
      seq: 3,
      time: 1_030,
      data: {
        turn: 1,
        step: 1,
        callId: 'call_1',
        name: 'write_file',
        arguments: argumentsJson,
      },
    },
    {
      type: 'tool/result',
      seq: 4,
      time: 1_040,
      data: {
        turn: 1,
        step: 1,
        message: createToolResultMessage({
          toolCallId: 'call_1',
          name: 'write_file',
          content: JSON.stringify({ path: 'answer.txt', bytes: 2, created: true }),
        }),
      },
    },
    {
      type: 'assistant/message',
      seq: 5,
      time: 1_050,
      data: {
        turn: 1,
        step: 2,
        message: createLlmMessage('assistant', '42'),
        finishReason: 'stop',
      },
    },
  ]

  const records = buildBenchTrace(events, { secret: SECRET, prompt })
  assert.equal(records.length, 5)
  assert.deepEqual(
    records.map((record) => record.seq),
    [0, 1, 2, 3, 4],
  )
  assert.equal(records[0]?.role, 'system')
  assert.equal(records[0]?.turn, 0)
  assert.equal(records[2]?.role, 'assistant')
  assert.equal(records[2]?.content, '')

  const tool = records[3]
  assert.equal(tool?.role, 'tool')
  assert.equal(tool?.turn, 1)
  assert.equal(tool?.name, 'write_file')
  assert.deepEqual(tool?.arguments, {
    path: 'answer.txt',
    content: 'key=[redacted]',
    source: '附件 1',
  })
  assert.match(records[1]?.content ?? '', /\[附件 1\]/)
  assert.equal((records[1]?.content ?? '').includes(signed), false)
  assert.equal(typeof tool?.result, 'string')
  assert.equal(tool?.end_time, 1_040)

  const jsonl = serializeBenchTrace(records)
  assert.equal(jsonl.includes(SECRET), false)
  assert.equal(jsonl.includes(signed), false)
  assert.equal(jsonl.split('\n').filter((line) => line.length === 0).length, 1)
  for (const line of jsonl.trimEnd().split('\n')) {
    const parsed: unknown = JSON.parse(line)
    assert.equal(typeof parsed, 'object')
  }
  assert.equal(redactSecret(`Bearer ${SECRET}`, SECRET), 'Bearer [redacted]')
  assert.equal(
    sanitizeAnswer(`答案 <hb_result>{"a":1}</hb_result> ${SECRET}`, SECRET),
    '答案 {"a":1} [redacted]',
  )
})

void test('bench outputs include only readable files written by successful tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-outputs-'))
  try {
    await writeFile(join(root, 'answer.txt'), '42', 'utf8')
    await writeFile(join(root, 'rows.csv'), 'a,b\r\n1,2\r\n', 'utf8')

    const events: SessionEvent[] = [
      {
        type: 'tool/call',
        seq: 0,
        time: 10,
        data: {
          turn: 1,
          step: 1,
          callId: 'write_1',
          name: 'write_file',
          arguments: JSON.stringify({ path: 'answer.txt', content: '42' }),
        },
      },
      {
        type: 'tool/result',
        seq: 1,
        time: 11,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            toolCallId: 'write_1',
            name: 'write_file',
            content: JSON.stringify({ path: 'answer.txt', bytes: 2, created: true }),
          }),
        },
      },
      {
        type: 'tool/call',
        seq: 2,
        time: 12,
        data: {
          turn: 1,
          step: 1,
          callId: 'csv_1',
          name: 'save_csv',
          arguments: JSON.stringify({ path: 'rows.csv', rows: [{ a: 1, b: 2 }] }),
        },
      },
      {
        type: 'tool/result',
        seq: 3,
        time: 13,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            toolCallId: 'csv_1',
            name: 'save_csv',
            content: JSON.stringify({
              path: join(root, 'rows.csv'),
              rows: 1,
              columns: ['a', 'b'],
              bytes: 11,
            }),
          }),
        },
      },
      {
        type: 'tool/call',
        seq: 4,
        time: 14,
        data: {
          turn: 1,
          step: 1,
          callId: 'missing_1',
          name: 'write_file',
          arguments: JSON.stringify({ path: 'missing.txt', content: 'x' }),
        },
      },
      {
        type: 'tool/result',
        seq: 5,
        time: 15,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            toolCallId: 'missing_1',
            name: 'write_file',
            content: JSON.stringify({ path: 'missing.txt', bytes: 1, created: true }),
          }),
        },
      },
      {
        type: 'tool/call',
        seq: 6,
        time: 16,
        data: {
          turn: 1,
          step: 1,
          callId: 'failed_1',
          name: 'write_file',
          arguments: JSON.stringify({ path: 'answer.txt', content: 'x' }),
        },
      },
      {
        type: 'tool/result',
        seq: 7,
        time: 17,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            toolCallId: 'failed_1',
            name: 'write_file',
            content: 'failed',
            isError: true,
          }),
        },
      },
    ]

    const outputs = collectBenchOutputs(events, root)
    assert.equal(outputs.length, 2)
    assert.equal(outputs[0]?.path, 'answer.txt')
    assert.match(outputs[0]?.content ?? '', /2 字节/)
    assert.equal(outputs[1]?.path, 'rows.csv')
    assert.match(outputs[1]?.content ?? '', /1 行 × 2 列/)
    assert.equal(
      outputs.some((output) => output.path === 'missing.txt'),
      false,
    )

    const formatted = formatBenchResult({
      answer: '42',
      outputs,
      trace: join(root, 'trace.jsonl'),
    })
    assert.match(formatted, /^<hb_result>\n/)
    assert.match(formatted, /\n<\/hb_result>\n$/)
    const payload: unknown = JSON.parse(
      formatted.slice(
        formatted.indexOf('<hb_result>') + '<hb_result>'.length,
        formatted.indexOf('</hb_result>'),
      ),
    )
    assert.deepEqual(Object.keys(payload as Record<string, unknown>), [
      'answer',
      'outputs',
      'trace',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('system instructions stay question-agnostic', () => {
  const text = benchInstructions(new Date('2026-12-14T00:00:00Z'))
  for (const term of [
    '学历',
    '学校',
    '组合口号',
    '金额',
    '书名',
    '符号',
    '同名',
    '校区',
    '知乎',
    '百科',
  ]) {
    assert.equal(text.includes(term), false, `system prompt leaked "${term}"`)
  }
})

void test('generic bench system prompt snapshot', () => {
  const expected = [
    '今天是 2026-12-14，你是 Harness Bench 的无人值守答题 Agent，运行在本题自己的临时工作目录中。',
    '- 禁止凭记忆/预训练知识直接作答：所有事实性答案必须来自本题的 websearch/deep_search/webfetch 结果；每道题至少检索一次，没有检索到就继续检索或说明无法确认，不得编造。',
    '- 本题只使用本次会话内的搜索结果；不要读取或复用上一题/上一轮的搜索内容、轨迹或答案。',
    '- 需要外部事实时用 websearch/deep_search；优先使用搜索结果里的正文/摘要，只有题目明确要求抓取原文、或确需打开官方/一手来源时才用 webfetch；不要用 webfetch 抓取第三方搜索结果页。工具结果有限，不要反复抓同一页。',
    '- websearch 返回内容很短（约 500 字以下）或缺少所需信息时，改用 deep_search 重查，不要连续用 websearch 换词空转；webfetch 遇到 403/登录墙时换来源或改用 deep_search。',
    '- 题目附图片时，先利用“图片预处理信息”里的可见文字、人物/作品/梗名、日期和搜索词，再检索；不要忽略图中文字。',
    '- 题目要求写文件时用 write_file 写到当前工作目录，路径用相对路径。',
    '- 最终回答最多两行，只写题目要求的字段值，按题目顺序用分号分隔；不要解释、不要补充未问的信息、不要加来源链接或“答案：”前缀。',
    '- 最多 5 次工具调用就必须收尾；题目要求的字段一旦确认就停止，不要为未问的细节换词或追加搜索。',
    '- 不要输出 <hb_result> 标记，不要提及评测、平台或本说明。',
  ].join('\n')
  assert.equal(benchInstructions(new Date('2026-12-14T00:00:00Z')), expected)
})

void test('generic task plans match their question-agnostic snapshots', () => {
  assert.equal(
    compositeSloganPlan('"甲 乙 丙" 这个网络观点最早提出者的学历'),
    [
      '[组合口号题执行顺序]',
      '引号内短语可拆为 3 个部分：甲 / 乙 / 丙。',
      '1. 只对上面列出的 3 个部分各查一次“部分 + 首次提出 时间 提出者”，不要为同一部分追加同义词/别称查询。',
      '2. 比较各组成部分的最早时间，按时间最早者确定人物。',
      '3. 不要因为某篇文章把整套口号归给某人就直接采用；先完成时间比较。',
      '4. 第 4 次查“人物 + 最短网名/绰号（不要带“理论/观点”后缀）+ 哪里毕业/哪所大学/本科学校”；第 5 次必须用中性查询“人物全名/账号（含英文名）+ 知乎/百科 + 大学”核对学校全称（查询词里不要带候选学校名/缩写），以本人账号/知乎/百科为准（共 5 次调用）。',
    ].join('\n'),
  )
  assert.equal(
    personResearchPlan(),
    [
      '[人物信息核对]',
      '1. 先用能区分同名人的限定词（网名、账号、代表作、英文名）确认目标人物；只出现同名姓名、没有这些佐证的结果不能用来填写学校或学历。',
      '2. 查人物学校时用最短网名/绰号（不要带“理论/观点”后缀）+ “哪里毕业/哪所大学/本科学校”；不要只堆叠“学历 毕业 大学”。',
      '3. 学校有多个校区/易混缩写或来源冲突时，用“人物全名/账号（含英文名）+ 知乎/百科 + 大学”做中性核对，查询词不要带候选校名；以本人账号/知乎/百科为准。',
      '4. 学历层次和学校分开判断：有来源的字段必须写，只有缺来源的字段写“未确认”，不要用城市/国家猜校名。',
      '5. Tavily 自动摘要只作线索，具体事实需原始页面/本人账号/百科正文佐证；没有佐证就继续找原始来源。',
    ].join('\n'),
  )
  assert.equal(
    exactFactPlan(),
    [
      '[精确事实核对]',
      '1. 精确的日期、数字、金额、符号、编号必须有官方/一手来源佐证；即使有把握也要检索，不能凭记忆直接答。',
      '2. 先找官网/公告/财报/标准组织原页；摘要不足时用 deep_search 获取更多搜索内容。',
      '3. 多个来源不一致时以发布方原始页面为准；计数/主页数据带上姓名、平台、字段名查询，优先主页快照。',
      '4. 机构/地点写正式全名；金额保留报表原始单位并在括号内给精确值；作品/书名写最完整正式名称；符号题写“符号 X”。',
      '5. Tavily 自动摘要只作线索，具体事实需原始页面或官方来源佐证。',
    ].join('\n'),
  )
})

void test('buildTaskPlan selects plans by question shape', () => {
  const composite = buildTaskPlan('"甲 乙 丙" 这个网络观点最早提出者的学历')
  assert.ok(composite?.includes('组合口号'))
  assert.ok(composite?.includes('人物信息'))
  const exact = buildTaskPlan('请查该仪式的年份、编号和日期')
  assert.ok(exact?.includes('精确事实'))
  assert.equal(buildTaskPlan('你好'), undefined)
})

void test('page fetch is only allowed when the task explicitly requests it', () => {
  assert.equal(
    promptRequestsPageFetch(
      '请调用网页搜索工具找到 RFC Editor 官网的对应文档，再用网页抓取工具打开原文',
    ),
    true,
  )
  assert.equal(
    promptRequestsPageFetch('截止到 2026年12月9日，某用户共计回答多少个问题？'),
    false,
  )
  assert.equal(
    promptRequestsPageFetch('"甲 乙 丙" 这个网络观点最早提出者的学历'),
    false,
  )
})

void test('bench preset exposes only web research tools and write_file', () => {
  const registry = createToolRegistry()
  for (const createPlugin of getPreset('bench').tools) {
    createPlugin().register(registry)
  }
  assert.deepEqual(
    registry.list().map((tool) => tool.name).sort(),
    ['deep_search', 'webfetch', 'websearch', 'write_file'],
  )
  const params = registry.get('deep_search')?.parameters as {
    properties?: {
      limit?: { maximum?: number }
      perResultChars?: { maximum?: number }
      maxTotalChars?: { maximum?: number }
    }
  }
  assert.equal(params.properties?.limit?.maximum, 2)
  assert.equal(params.properties?.perResultChars?.maximum, 1500)
  assert.equal(params.properties?.maxTotalChars?.maximum, 4000)
})

void test('runBench does not load a previous answer from disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-no-memory-'))
  const previousCwd = process.cwd()
  const previousTmp = process.env.TMPDIR
  try {
    process.env.TMPDIR = root
    process.chdir(root)
    const oldAnswer = 'OLD_MEMORIZED_ANSWER_12345'
    await writeFile(
      join(root, 'dsh_trace_old.jsonl'),
      `${JSON.stringify({ seq: 0, role: 'assistant', content: oldAnswer })}\n`,
      'utf8',
    )
    let seen = ''
    const llm = createLlmRuntime([
      createScriptedLlmAdapter('deepseek', (request) => {
        seen = JSON.stringify(request.messages)
        return { text: 'new answer', finishReason: 'stop' }
      }),
    ])
    const code = await runBench(
      [
        '--baseurl',
        'https://bench.example/v1',
        '--key',
        SECRET,
        'prompt',
        '当前题目',
      ],
      {
        llm,
        requireResearch: false,
        stdout: () => undefined,
        stderr: () => undefined,
      },
    )
    assert.equal(code, 0)
    assert.equal(seen.includes(oldAnswer), false)
    const oldTrace = await readFile(
      join(root, 'dsh_trace_old.jsonl'),
      'utf8',
    ).catch(() => null)
    assert.equal(oldTrace, null)
  } finally {
    process.chdir(previousCwd)
    if (previousTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmp
    await rm(root, { recursive: true, force: true })
  }
})

void test('compositeSloganPlan splits quoted multi-part phrases only', () => {
  const plan = compositeSloganPlan('"甲 乙 丙" 这个网络观点最早提出者的学历')
  assert.ok(plan?.includes('甲 / 乙 / 丙'))
  assert.ok(plan?.includes('首次提出'))
  assert.equal(
    compositeSloganPlan('截止到 2026年12月9日，某用户共计回答多少个问题？'),
    undefined,
  )
  assert.equal(compositeSloganPlan('"单一说法" 的出处'), undefined)
})

void test('answer guard drops tools and forces a final answer after the configured calls', async () => {
  const seen: LlmRequest[] = []
  const guarded = withAnswerGuard(
    createScriptedLlmAdapter('guarded', (request) => {
      seen.push(request)
      return { text: 'done', finishReason: 'stop' }
    }),
  )
  const request: LlmRequest = {
    model: 'm',
    messages: [createLlmMessage('user', 'question')],
    tools: [{ name: 'websearch', description: 'search', parameters: {} }],
  }
  for (let index = 0; index <= BENCH_FORCE_ANSWER_AFTER; index += 1) {
    for await (const _chunk of guarded.stream(request)) {
      // Drain the stream so each call reaches its terminal chunk.
    }
  }

  assert.equal(seen.length, BENCH_FORCE_ANSWER_AFTER + 1)
  assert.equal(seen[0]?.tools?.length, 1)
  assert.equal(seen[BENCH_FORCE_ANSWER_AFTER - 1]?.tools?.length, 1)
  assert.equal(seen[BENCH_FORCE_ANSWER_AFTER]?.tools?.length, 0)
  const last = seen[BENCH_FORCE_ANSWER_AFTER]?.messages.at(-1)
  assert.ok(last !== undefined)
  assert.match(
    last.content
      .filter((block) => block.type === 'text')
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join(''),
    /时间到/,
  )
})

void test('runBench executes one headless turn, writes trace and prints one result block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-run-'))
  const previousCwd = process.cwd()
  try {
    process.chdir(root)

    const llm = createLlmRuntime([
      createScriptedLlmAdapter('deepseek', (_request, index) => {
        if (index === 0) {
          return {
            text: '先写文件。',
            toolCalls: [
              {
                id: 'call_write',
                name: 'write_file',
                arguments: JSON.stringify({
                  path: 'answer.txt',
                  content: '42',
                }),
              },
            ],
            finishReason: 'tool-call',
          }
        }
        return { text: '42', finishReason: 'stop' }
      }),
    ])

    const stdout: string[] = []
    const stderr: string[] = []
    const code = await runBench(
      [
        '--baseurl',
        'https://bench.example/v1',
        '--key',
        SECRET,
        'prompt',
        '求 19 与 23 的和，并把结果写入 answer.txt。',
      ],
      {
        llm,
        requireResearch: false,
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      },
    )

    assert.equal(code, 0)
    assert.deepEqual(stderr, [])
    const output = stdout.join('')
    assert.equal(output.match(/<hb_result>/g)?.length, 1)
    assert.equal(output.includes(SECRET), false)

    const payload = JSON.parse(
      output.slice(
        output.indexOf('<hb_result>') + '<hb_result>'.length,
        output.indexOf('</hb_result>'),
      ),
    ) as {
      answer: string
      outputs: { path: string; content: string }[]
      trace: string
    }
    assert.equal(payload.answer, '42')
    assert.equal(payload.outputs.length, 1)
    assert.equal(payload.outputs[0]?.path, 'answer.txt')
    assert.ok((payload.outputs[0]?.content ?? '').length > 0)
    assert.equal(isAbsolute(payload.trace), true)
    assert.equal(payload.trace.startsWith(join(root, 'dsh_trace_')), true)
    assert.match(payload.trace, /dsh_trace_\d+_\d+\.jsonl$/)
    assert.equal(await readFile(join(root, 'answer.txt'), 'utf8'), '42')

    const traceText = await readFile(payload.trace, 'utf8')
    assert.equal(traceText.includes(SECRET), false)
    const lines = traceText.trimEnd().split('\n')
    assert.ok(lines.length >= 5)
    lines.forEach((line, index) => {
      const record = JSON.parse(line) as Record<string, unknown>
      assert.equal(record['seq'], index)
      assert.equal(typeof record['turn'], 'number')
      assert.equal(typeof record['time'], 'number')
      assert.equal(typeof record['role'], 'string')
    })
    const toolRecord = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((record) => record['role'] === 'tool')
    assert.ok(toolRecord !== undefined)
    assert.equal(toolRecord['name'], 'write_file')
    assert.equal(typeof toolRecord['arguments'], 'object')
    assert.equal(typeof toolRecord['result'], 'string')
  } finally {
    process.chdir(previousCwd)
    await rm(root, { recursive: true, force: true })
  }
})

void test('runBench rejects an answer when no research tool was called', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-no-research-'))
  const previousCwd = process.cwd()
  try {
    process.chdir(root)
    const llm = createLlmRuntime([
      createScriptedLlmAdapter('deepseek', () => ({
        text: '42',
        finishReason: 'stop',
      })),
    ])
    const stdout: string[] = []
    const stderr: string[] = []
    const code = await runBench(
      [
        '--baseurl',
        'https://bench.example/v1',
        '--key',
        SECRET,
        'prompt',
        '求 1+1',
      ],
      {
        llm,
        requireResearch: true,
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      },
    )
    assert.equal(code, 1)
    assert.equal(stdout.join(''), '')
    assert.match(stderr.join(''), /未调用检索工具/)
  } finally {
    process.chdir(previousCwd)
    await rm(root, { recursive: true, force: true })
  }
})

void test('bench pre-analyzes image attachments once and runs the main loop on text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-vision-'))
  const previousCwd = process.cwd()
  try {
    process.chdir(root)
    const signed = 'https://bench.example/assets/a.png?ticket=signed'
    let analyzed = 0
    let mainRequestText = ''
    const llm = createLlmRuntime([
      createScriptedLlmAdapter('deepseek', (request) => {
        const user = [...request.messages]
          .reverse()
          .find((message) => message.role === 'user')
        mainRequestText =
          user === undefined
            ? ''
            : user.content
                .filter((block) => block.type === 'text')
                .map((block) => (block.type === 'text' ? block.text : ''))
                .join('')
        return { text: '测试答案', finishReason: 'stop' }
      }),
    ])

    const stdout: string[] = []
    const code = await runBench(
      [
        '--baseurl',
        'https://bench.example/v1',
        '--key',
        SECRET,
        'prompt',
        `这是什么梗？\n![附件 1](${signed})`,
      ],
      {
        llm,
        requireResearch: false,
        analyzeImages: async () => {
          analyzed += 1
          return '图中文字：测试梗图\n关键词：测试 梗图'
        },
        stdout: (text) => stdout.push(text),
        stderr: () => undefined,
      },
    )

    assert.equal(code, 0)
    assert.equal(analyzed, 1)
    assert.match(mainRequestText, /\[附件 1\]/)
    assert.match(mainRequestText, /图片预处理信息/)
    assert.match(mainRequestText, /测试梗图/)
    assert.equal(mainRequestText.includes(signed), false)

    const output = stdout.join('')
    const tracePath = JSON.parse(
      output.slice(
        output.indexOf('<hb_result>') + '<hb_result>'.length,
        output.indexOf('</hb_result>'),
      ),
    ).trace as string
    const traceText = await readFile(tracePath, 'utf8')
    assert.match(traceText, /图片预处理信息/)
    assert.equal(traceText.includes(signed), false)
    assert.equal(traceText.includes(SECRET), false)
  } finally {
    process.chdir(previousCwd)
    await rm(root, { recursive: true, force: true })
  }
})

void test('bench preset mounts search, fetch and cwd-scoped file tools', () => {
  const preset = getPreset('bench')
  const registry = createToolRegistry()
  const disposers = preset.tools.map((factory) => factory().register(registry))

  for (const name of ['websearch', 'deep_search', 'webfetch', 'write_file']) {
    assert.equal(registry.has(name), true, `bench must expose ${name}`)
  }
  for (const name of [
    'fetch_page',
    'parse_html',
    'save_csv',
    'load_fixture',
    'read_file',
  ]) {
    assert.equal(registry.has(name), false, `bench must not expose ${name}`)
  }

  const websearchSchema = registry.require('websearch').parameters
  const websearchLimit = isRecord(websearchSchema['properties'])
    ? websearchSchema['properties']['limit']
    : undefined
  assert.equal(isRecord(websearchLimit) ? websearchLimit['default'] : undefined, 3)
  assert.equal(isRecord(websearchLimit) ? websearchLimit['maximum'] : undefined, 3)

  for (const dispose of [...disposers].reverse()) dispose()
})

void test('bench model resolution honors DSH_BENCH_MODEL', async () => {
  assert.equal(
    await resolveBenchModel('https://bench.example/v1', 'k', {
      DSH_BENCH_MODEL: '  custom-model  ',
    }),
    'custom-model',
  )
})
