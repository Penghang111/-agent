/**
 * Offline analyze_image tests: URL validation, injected analyzer input,
 * truncation and cancellation. No network or vision model required.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ANALYZE_IMAGE_TOOL_NAME,
  createImageAnalysisTool,
  createVisionPlugin,
  DEFAULT_IMAGE_QUESTION,
} from '../../../src/plugins/vision'
import type { ImageAnalysisOutput } from '../../../src/plugins/vision'
import { createToolRegistry } from '../../../src/index'
import { createTestContext, runTool } from '../crawler/helpers'

void test('analyze_image passes url and question to the injected analyzer', async () => {
  const calls: Array<{ url: string; question: string }> = []
  const tool = createImageAnalysisTool({
    analyze: async (input) => {
      calls.push(input)
      return '  epoch 1, 3, 5  '
    },
  })
  const output = await runTool<ImageAnalysisOutput>(
    tool,
    {
      url: 'https://example.com/chart.png',
      question: '哪几个 epoch 橙色曲线更高？',
    },
    createTestContext(),
  )
  assert.deepEqual(calls, [
    {
      url: 'https://example.com/chart.png',
      question: '哪几个 epoch 橙色曲线更高？',
    },
  ])
  assert.equal(output.url, 'https://example.com/chart.png')
  assert.equal(output.analysis, 'epoch 1, 3, 5')
  assert.equal(output.truncated, false)
})

void test('analyze_image uses the generic question and caps analysis length', async () => {
  let seenQuestion = ''
  const tool = createImageAnalysisTool({
    maxChars: 10,
    analyze: async (input) => {
      seenQuestion = input.question
      return '0123456789ABCDEF'
    },
  })
  const output = await runTool<ImageAnalysisOutput>(
    tool,
    { url: 'https://example.com/chart.png' },
    createTestContext(),
  )
  assert.equal(seenQuestion, DEFAULT_IMAGE_QUESTION)
  assert.equal(output.analysis, '0123456789')
  assert.equal(output.truncated, true)
})

void test('analyze_image rejects non-http(s) URLs and empty results', async () => {
  const tool = createImageAnalysisTool({
    analyze: async () => 'visible text',
  })
  await assert.rejects(
    tool.execute({ url: 'file:///etc/passwd' }, createTestContext()),
    /http/i,
  )

  const empty = createImageAnalysisTool({ analyze: async () => '   ' })
  await assert.rejects(
    empty.execute({ url: 'https://example.com/x.png' }, createTestContext()),
    /no visible information/,
  )
})

void test('vision plugin registers analyze_image', () => {
  const registry = createToolRegistry()
  createVisionPlugin({ analyze: async () => 'ok' }).register(registry)
  assert.equal(registry.list()[0]?.name, ANALYZE_IMAGE_TOOL_NAME)
})

void test('analyze_image forwards cancellation to the analyzer', async () => {
  const controller = new AbortController()
  const tool = createImageAnalysisTool({
    analyze: async (_input, signal) => {
      assert.equal(signal, controller.signal)
      controller.abort()
      signal.throwIfAborted()
      return 'unreachable'
    },
  })
  await assert.rejects(
    tool.execute(
      { url: 'https://example.com/x.png' },
      { ...createTestContext(), signal: controller.signal },
    ),
  )
})
