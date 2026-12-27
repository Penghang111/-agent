/**
 * Offline crawler end-to-end: a scripted model chains
 * load_fixture → parse_html → save_csv through the real agent loop.
 *
 * No network, no API key. The only side effect is a temp output directory.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createAgent,
  createLlmRuntime,
  createScope,
  createScriptedLlmAdapter,
  createSessionStore,
  createToolRegistry,
} from '../../../src/index'
import type { LlmRequest, ScriptedTurn } from '../../../src/index'
import { createCrawlerPlugin } from '../../../src/plugins/crawler'
import type { ParseHtmlSelector } from '../../../src/plugins/crawler'
import {
  assertClosedBoundaries,
  isRecord,
  latestToolPayload,
} from './helpers'

const FIXTURES_DIR = join(__dirname, '../../../fixtures')

const SELECTORS: Readonly<Record<string, ParseHtmlSelector>> = {
  title: 'h1.title',
  link: 'a.link@href',
  price: { selector: 'span.price', pattern: '\\$([0-9.]+)' },
}

function createCrawlerScript(): (request: LlmRequest, index: number) => ScriptedTurn {
  return (request, index): ScriptedTurn => {
    if (index === 0) {
      return {
        text: '先读取离线样本。',
        toolCalls: [
          {
            id: 'call_load_fixture',
            name: 'load_fixture',
            arguments: JSON.stringify({ name: 'crawler/sample.html' }),
          },
        ],
        finishReason: 'tool-call',
      }
    }

    if (index === 1) {
      const payload = latestToolPayload(request)
      const html = payload['content']
      assert.equal(typeof html, 'string', 'load_fixture must return content')
      return {
        text: '从样本中解析字段。',
        toolCalls: [
          {
            id: 'call_parse_html',
            name: 'parse_html',
            arguments: JSON.stringify({ html, selectors: SELECTORS }),
          },
        ],
        finishReason: 'tool-call',
      }
    }

    if (index === 2) {
      const payload = latestToolPayload(request)
      const fields = payload['fields']
      assert.ok(isRecord(fields), 'parse_html must return a fields object')
      return {
        text: '把解析结果写成 CSV。',
        toolCalls: [
          {
            id: 'call_save_csv',
            name: 'save_csv',
            arguments: JSON.stringify({
              rows: [
                {
                  title: fields['title'],
                  link: fields['link'],
                  price: fields['price'],
                },
              ],
              path: 'output/items.csv',
              columns: ['title', 'link', 'price'],
            }),
          },
        ],
        finishReason: 'tool-call',
      }
    }

    const payload = latestToolPayload(request)
    return {
      text: `已写入 ${String(payload['path'])}，共 ${String(payload['rows'])} 行。`,
      finishReason: 'stop',
    }
  }
}

void test('load_fixture → parse_html → save_csv runs through the agent loop', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'crawler-e2e-'))
  try {
    const registry = createToolRegistry()
    createCrawlerPlugin({
      cwd: workDir,
      fixtureDir: FIXTURES_DIR,
    }).register(registry)

    const session = createSessionStore().create({
      title: 'crawler e2e',
      cwd: workDir,
    })
    const agent = createAgent({
      name: 'Crawler Agent',
      instructions: 'Chain the crawler tools when asked for a CSV.',
      provider: 'crawler-e2e',
      model: 'scripted',
      llm: createLlmRuntime([
        createScriptedLlmAdapter('crawler-e2e', createCrawlerScript()),
      ]),
      scope: createScope('crawler-e2e'),
      tools: registry,
      session,
      maxSteps: 6,
      cwd: workDir,
    })

    const result = await agent.run('把离线样本解析成 CSV')

    assert.equal(result.status, 'completed')
    assert.match(result.response, /output\/items\.csv/)
    assert.match(result.response, /共 1 行/)

    const csv = await readFile(join(workDir, 'output/items.csv'), 'utf8')
    assert.equal(
      csv,
      'title,link,price\r\n' +
        'First & Best,/items/1,10.50\r\n',
    )

    const calls = session.events.filter((event) => event.type === 'tool/call')
    const results = session.events.filter((event) => event.type === 'tool/result')
    assert.deepEqual(
      calls.map((event) => (event.type === 'tool/call' ? event.data.name : '')),
      ['load_fixture', 'parse_html', 'save_csv'],
    )
    assert.equal(results.length, 3)
    assertClosedBoundaries(session.events)
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})
