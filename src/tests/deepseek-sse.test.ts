/**
 * Offline DeepSeek SSE tests.
 *
 * The sample below mirrors the OpenAI-compatible stream DeepSeek returns,
 * including split tool-call arguments, a usage-only event and `[DONE]`.
 * No network or API key is involved.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import type { LlmStreamChunk } from '../core/llm/types'
import { createDeepSeekAdapter } from '../plugins/providers/deepseek/adapter'
import {
  createDeepSeekSseState,
  flushDeepSeekSse,
  parseDeepSeekSseFragment,
  parseDeepSeekSseText,
} from '../plugins/providers/deepseek/sse'

const RECORDED_SSE = [
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}',
  '',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}',
  '',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}',
  '',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"add","arguments":"{\\"a\\":1,"}}]},"finish_reason":null}]}',
  '',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"b\\":2}"}}]},"finish_reason":null}]}',
  '',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
  '',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
  '',
  'data: [DONE]',
  '',
].join('\n')

void test('deepseek SSE sample maps to the core chunk vocabulary', () => {
  const chunks = parseDeepSeekSseText(RECORDED_SSE)

  assert.deepEqual(
    chunks.map((chunk) => chunk.type),
    ['text-delta', 'text-delta', 'usage', 'tool-call', 'done'],
  )

  const text = chunks
    .filter((chunk) => chunk.type === 'text-delta')
    .map((chunk) => chunk.delta)
    .join('')
  assert.equal(text, 'Hello')

  const toolCall = chunks.find((chunk) => chunk.type === 'tool-call')
  assert.ok(toolCall !== undefined && toolCall.type === 'tool-call')
  assert.equal(toolCall.callId, 'call_0')
  assert.equal(toolCall.name, 'add')
  assert.deepEqual(JSON.parse(toolCall.arguments), { a: 1, b: 2 })

  const usage = chunks.find((chunk) => chunk.type === 'usage')
  assert.ok(usage !== undefined && usage.type === 'usage')
  assert.deepEqual(usage.usage, { inputTokens: 10, outputTokens: 5 })

  const done = chunks.find((chunk) => chunk.type === 'done')
  assert.ok(done !== undefined && done.type === 'done')
  assert.equal(done.finishReason, 'tool-call')
})

void test('deepseek SSE parsing is independent of network fragmentation', () => {
  let state = createDeepSeekSseState()
  const chunks: LlmStreamChunk[] = []

  for (let offset = 0; offset < RECORDED_SSE.length; offset += 7) {
    const parsed = parseDeepSeekSseFragment(
      RECORDED_SSE.slice(offset, offset + 7),
      state,
    )
    state = parsed.state
    chunks.push(...parsed.chunks)
  }

  const flushed = flushDeepSeekSse(state)
  chunks.push(...flushed.chunks)

  assert.deepEqual(chunks, [...parseDeepSeekSseText(RECORDED_SSE)])
})

void test('deepseek adapter rejects a missing key with a clear error', () => {
  assert.throws(
    () => createDeepSeekAdapter({ apiKey: '   ' }),
    /DeepSeek API key is missing/,
  )
})
