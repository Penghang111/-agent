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
  collectBenchOutputs,
  formatBenchResult,
  isBenchInvocation,
  parseBenchArgs,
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
    '- 回答必须基于本题中实际检索到的结果，不得凭记忆或预训练知识编造；没有检索到就说明无法确认。',
    '- 只能使用本次会话内的搜索结果，不要复用上一题/上一轮的内容、轨迹或答案。',
    '- 需要外部事实时使用可用的检索工具；按题目要求作答。',
  ].join('\n')
  assert.equal(benchInstructions(new Date('2026-12-14T00:00:00Z')), expected)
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
