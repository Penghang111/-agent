/**
 * Offline end-to-end demo: agent authors the midterm lab report.
 *
 * Uses the report preset (report-writer skill) + a scripted LLM adapter that
 * emits one `compose_report` tool call carrying structured facts. The agent loop
 * executes the tool, appends all boundaries to the append-only session, and the
 * generated Markdown is written to docs/midterm-report.md. No network or key.
 */

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createAgent,
  createLlmRuntime,
  createScope,
  createScriptedLlmAdapter,
  createSessionStore,
  createToolRegistry,
  getMessageText,
  getToolCalls,
  getToolResults,
} from './index'
import { createReportWriterPlugin } from './plugins/report-writer'
import type { ComposeReportOutput } from './plugins/report-writer'
import { MIDTERM_REPORT_INPUT } from './demo-report-content'

async function main(): Promise<void> {
  const scope = createScope('midterm-report', { metadata: { purpose: 'agent-authored-report' } })
  const tools = createToolRegistry()
  const dispose = createReportWriterPlugin().register(tools)

  const llm = createLlmRuntime([
    createScriptedLlmAdapter('report', [
      {
        text: '我将调用 report-writer 技能，依据结构化事实自动组装中期实验报告。',
        toolCalls: [
          {
            id: 'call_report_1',
            name: 'compose_report',
            arguments: JSON.stringify(MIDTERM_REPORT_INPUT),
          },
        ],
        finishReason: 'tool-call',
      },
      {
        text: '中期实验报告已由 agent 自动撰写完成并写入 docs/midterm-report.md。',
        finishReason: 'stop',
      },
    ]),
  ])

  const store = createSessionStore()
  const session = store.create({ title: 'agent-authored midterm report', cwd: process.cwd() })
  const agent = createAgent({
    name: 'Report Authoring Agent',
    instructions: 'Use the compose_report tool to author the midterm lab report from structured facts.',
    provider: 'report',
    model: 'scripted-report-model',
    llm,
    scope,
    tools,
    session,
    maxSteps: 4,
    cwd: process.cwd(),
  })

  const observedEvents: string[] = []
  session.onEvent((event) => observedEvents.push(event.type))

  const result = await agent.run('请按中期实验报告要求自动撰写报告')
  assert.equal(result.status, 'completed')
  assert.equal(result.response, '中期实验报告已由 agent 自动撰写完成并写入 docs/midterm-report.md。')

  const toolResults = session.events.flatMap((event) =>
    event.type === 'tool/result' ? getToolResults(event.data.message) : [],
  )
  assert.equal(toolResults.length, 1)
  assert.equal(toolResults[0]?.isError, undefined)
  assert.equal(toolResults[0]?.name, 'compose_report')

  const output = JSON.parse(toolResults[0]?.content ?? '{}') as ComposeReportOutput
  assert.ok(output.markdown.length > 0)
  assert.equal(output.stats.sectionCount, 6)
  assert.equal(output.warnings.length, 0)

  const docsDir = resolve(process.cwd(), 'docs')
  mkdirSync(docsDir, { recursive: true })
  const outPath = resolve(docsDir, 'midterm-report.md')
  writeFileSync(outPath, output.markdown, 'utf8')

  console.log('=== Agent result ===')
  console.log({ status: result.status, response: result.response, steps: session.events.filter((e) => e.type === 'step/start').length })
  console.log('\n=== Report stats ===')
  console.log(output.stats)
  console.log('\n=== Session events ===')
  for (const event of session.events) console.log(`${event.seq.toString().padStart(2, '0')} ${event.type}`)
  console.log('\n=== Derived model history ===')
  for (const message of session.deriveMessages()) {
    const calls = getToolCalls(message)
    const results = getToolResults(message)
    const summary =
      message.role === 'assistant' && calls.length > 0
        ? `${getMessageText(message)} [calls: ${calls.map((c) => c.name).join(', ')}]`
        : message.role === 'tool'
          ? results.map((r) => `${r.name} -> ${r.content.length} chars`).join('; ')
          : getMessageText(message)
    console.log(`[${message.role}] ${summary}`)
  }
  console.log('\n=== Projections ===')
  console.log('observed events:', [...new Set(observedEvents)].join(', '))
  console.log('written:', outPath)
  dispose()
}

void main()
