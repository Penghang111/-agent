/**
 * Offline tests for the report-writer plugin.
 *
 * No network or API key. Verifies deterministic rendering, disclosure stats,
 * tool registration, input validation and cancellation forwarding.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createToolRegistry } from '../../../src/core/tools'
import {
  COMPOSE_REPORT_TOOL_NAME,
  composeReport,
  createReportWriterPlugin,
} from '../../../src/plugins/report-writer'
import type { ComposeReportInput } from '../../../src/plugins/report-writer'

const SAMPLE: ComposeReportInput = {
  title: '中期实验报告',
  cover: {
    course: '数据爬虫与清洗',
    project: '自动撰写',
    location: '明达楼409',
    hours: '4',
    type: '验证性',
    instructor: '卢禹锟',
    major: '数据科学与大数据技术',
    class: '24级1班',
    studentId: '202408384134',
    name: '彭航',
    date: '2026 年 12 月 27 日',
  },
  sections: [
    { title: '实验目的', blocks: [{ kind: 'paragraph', text: '目的说明。' }] },
    {
      title: '实验过程',
      blocks: [
        { kind: 'command', lines: ['npm run check', 'npm run build'] },
        { kind: 'code', lines: ['const x = 1', 'console.log(x)'] },
      ],
    },
    {
      title: '结果分析',
      blocks: [
        { kind: 'image', caption: '截图 1', placeholder: '【截图 1：占位】' },
      ],
    },
  ],
}

void test('composeReport renders numbered sections and cover deterministically', () => {
  const a = composeReport(SAMPLE)
  const b = composeReport(SAMPLE)
  assert.equal(a.markdown, b.markdown, 'renderer must be deterministic')
  assert.match(a.markdown, /^# 中期实验报告/)
  assert.match(a.markdown, /\| 实验地点 \| 明达楼409 \|/)
  assert.match(a.markdown, /## 一、实验目的/)
  assert.match(a.markdown, /## 二、实验过程/)
  assert.match(a.markdown, /## 三、结果分析/)
  assert.match(a.markdown, /```bash\nnpm run check\nnpm run build\n```/)
  assert.match(a.markdown, /\[1x1 图片占位\] 【截图 1：占位】/)
})

void test('composeReport discloses accurate statistics and warnings', () => {
  const out = composeReport(SAMPLE)
  assert.deepEqual(out.stats, {
    sectionCount: 3,
    blockCount: 4,
    commandCount: 1,
    codeLineCount: 2,
    imagePlaceholderCount: 1,
    charCount: out.markdown.length,
  })
  assert.deepEqual(out.warnings, [])
  const withEmpty = composeReport({ ...SAMPLE, sections: [{ title: '空节', blocks: [] }] })
  assert.equal(withEmpty.warnings.length, 1)
})

void test('report-writer plugin registers only compose_report and honours cancellation', async () => {
  const plugin = createReportWriterPlugin()
  assert.equal(plugin.name, 'report-writer')
  assert.equal(plugin.tool.name, COMPOSE_REPORT_TOOL_NAME)
  const registry = createToolRegistry()
  const dispose = plugin.register(registry)
  assert.equal(registry.has(COMPOSE_REPORT_TOOL_NAME), true)
  assert.equal(registry.list().length, 1)

  const ctx = {
    scope: { name: 'test' },
    sessionId: 's',
    callId: 'c',
    signal: new AbortController().signal,
  } as unknown as Parameters<typeof plugin.tool.execute>[1]

  const ok = await plugin.tool.execute(SAMPLE, ctx) as { stats: { sectionCount: number } }
  assert.equal(ok.stats.sectionCount, 3)

  await assert.rejects(
    () => plugin.tool.execute({ cover: {}, sections: [] }, ctx),
    /cover\.course must be a string/,
  )

  const aborted = new AbortController()
  aborted.abort(new Error('cancelled'))
  const abortedCtx = { ...ctx, signal: aborted.signal }
  await assert.rejects(
    () => plugin.tool.execute(SAMPLE, abortedCtx),
    /cancelled/,
  )

  dispose()
  assert.equal(registry.has(COMPOSE_REPORT_TOOL_NAME), false)
})
