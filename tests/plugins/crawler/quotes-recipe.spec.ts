/**
 * Offline assertion test for recipe #2 (`recipes/quotes.json`).
 *
 * A scripted model chains load_fixture → parse_html → save_csv through the real
 * agent loop, using only the recipe's selectors, columns and storage path.
 * No network, no API key.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

const REPO_ROOT = join(__dirname, '../../..')
const FIXTURES_DIR = join(REPO_ROOT, 'fixtures')
const RECIPE_PATH = join(REPO_ROOT, 'recipes/quotes.json')

interface QuotesRecipe {
  readonly id: string
  readonly fixture: { readonly name: string }
  readonly target: { readonly url: string }
  readonly extract: {
    readonly selectors: Readonly<Record<string, ParseHtmlSelector>>
    readonly fieldOrder: readonly string[]
  }
  readonly storage: {
    readonly path: string
    readonly columns: readonly string[]
    readonly includeHeader?: boolean
  }
}

function readRecipe(): QuotesRecipe {
  const payload: unknown = JSON.parse(readFileSync(RECIPE_PATH, 'utf8'))
  assert.ok(isRecord(payload), 'recipe must be a JSON object')
  const fixture = payload['fixture']
  const target = payload['target']
  const extract = payload['extract']
  const storage = payload['storage']
  assert.ok(isRecord(fixture) && typeof fixture['name'] === 'string')
  assert.ok(isRecord(target) && typeof target['url'] === 'string')
  assert.ok(isRecord(extract) && isRecord(extract['selectors']))
  assert.ok(Array.isArray(extract['fieldOrder']))
  assert.ok(isRecord(storage) && typeof storage['path'] === 'string')
  assert.ok(Array.isArray(storage['columns']))

  return payload as unknown as QuotesRecipe
}

function createQuotesScript(
  recipe: QuotesRecipe,
): (request: LlmRequest, index: number) => ScriptedTurn {
  return (request, index): ScriptedTurn => {
    if (index === 0) {
      return {
        text: '读取已录制的 quotes 首页样本。',
        toolCalls: [
          {
            id: 'call_load_quotes_fixture',
            name: 'load_fixture',
            arguments: JSON.stringify({ name: recipe.fixture.name }),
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
        text: '按 recipe 的选择器解析名言、作者、标签。',
        toolCalls: [
          {
            id: 'call_parse_quotes_html',
            name: 'parse_html',
            arguments: JSON.stringify({
              html,
              selectors: recipe.extract.selectors,
            }),
          },
        ],
        finishReason: 'tool-call',
      }
    }

    if (index === 2) {
      const payload = latestToolPayload(request)
      const fields = payload['fields']
      assert.ok(isRecord(fields), 'parse_html must return a fields object')

      const columns = recipe.storage.columns
      const arrays = columns.map((column) => {
        const value = fields[column]
        assert.ok(Array.isArray(value), `${column} must be an array`)
        return value as readonly unknown[]
      })
      const rowCount = arrays[0]?.length ?? 0
      assert.equal(rowCount, 10, 'fixture should contain 10 quotes')
      for (const [columnIndex, values] of arrays.entries()) {
        assert.equal(
          values.length,
          rowCount,
          `${columns[columnIndex]} must align with the first column`,
        )
      }

      const rows = Array.from({ length: rowCount }, (_, rowIndex) =>
        Object.fromEntries(
          columns.map((column, columnIndex) => [
            column,
            arrays[columnIndex]?.[rowIndex],
          ]),
        ),
      )

      return {
        text: '把 10 行合并后写入 quotes.csv。',
        toolCalls: [
          {
            id: 'call_save_quotes_csv',
            name: 'save_csv',
            arguments: JSON.stringify({
              rows,
              path: recipe.storage.path,
              columns,
              ...(recipe.storage.includeHeader === undefined
                ? {}
                : { includeHeader: recipe.storage.includeHeader }),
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

void test('recipe quotes: fixture chain writes the expected CSV and closes boundaries', async () => {
  const recipe = readRecipe()

  assert.equal(recipe.id, 'quotes')
  assert.equal(recipe.target.url, 'https://quotes.toscrape.com/')
  assert.deepEqual(recipe.storage.columns, ['quote', 'author', 'tags'])
  for (const column of recipe.storage.columns) {
    assert.ok(
      recipe.extract.selectors[column] !== undefined,
      `recipe selector missing for "${column}"`,
    )
  }

  const workDir = await mkdtemp(join(tmpdir(), 'quotes-recipe-'))
  try {
    const registry = createToolRegistry()
    createCrawlerPlugin({
      cwd: workDir,
      fixtureDir: FIXTURES_DIR,
    }).register(registry)

    const session = createSessionStore().create({
      title: 'recipe quotes',
      cwd: workDir,
    })
    const agent = createAgent({
      name: 'Quotes Recipe Agent',
      instructions: 'Follow recipes/quotes.json and produce quotes.csv.',
      provider: 'quotes-recipe',
      model: 'scripted',
      llm: createLlmRuntime([
        createScriptedLlmAdapter('quotes-recipe', createQuotesScript(recipe)),
      ]),
      scope: createScope('quotes-recipe'),
      tools: registry,
      session,
      maxSteps: 6,
      cwd: workDir,
    })

    const result = await agent.run('按 recipe #2 生成 quotes.csv')

    assert.equal(result.status, 'completed')
    assert.match(result.response, /quotes\.csv/)
    assert.match(result.response, /共 10 行/)

    const csv = await readFile(join(workDir, recipe.storage.path), 'utf8')
    const lines = csv.split('\r\n').filter((line) => line.length > 0)
    assert.equal(lines.length, 11, 'one header + 10 data rows')
    assert.equal(lines[0], 'quote,author,tags')
    assert.equal(
      lines[1],
      '“The world as we have created it is a process of our thinking. ' +
        'It cannot be changed without changing our thinking.”,' +
        'Albert Einstein,"change,deep-thoughts,thinking,world"',
    )
    assert.equal(
      lines[10],
      '"“A day without sunshine is like, you know, night.”",' +
        'Steve Martin,"humor,obvious,simile"',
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
