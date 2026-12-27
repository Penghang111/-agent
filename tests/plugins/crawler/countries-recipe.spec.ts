/**
 * Offline assertion test for recipe #3 (`recipes/countries.json`).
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
const RECIPE_PATH = join(REPO_ROOT, 'recipes/countries.json')

interface CountriesRecipe {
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

function readRecipe(): CountriesRecipe {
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

  return payload as unknown as CountriesRecipe
}

function createCountriesScript(
  recipe: CountriesRecipe,
): (request: LlmRequest, index: number) => ScriptedTurn {
  return (request, index): ScriptedTurn => {
    if (index === 0) {
      return {
        text: '读取已录制的 countries 首页样本。',
        toolCalls: [
          {
            id: 'call_load_countries_fixture',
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
        text: '按 recipe 的选择器解析国家、首都、人口、面积。',
        toolCalls: [
          {
            id: 'call_parse_countries_html',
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
      assert.equal(rowCount, 250, 'fixture should contain 250 countries')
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
        text: '把 250 行合并后写入 countries.csv。',
        toolCalls: [
          {
            id: 'call_save_countries_csv',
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

void test('recipe countries: fixture chain writes 250 rows and closes boundaries', async () => {
  const recipe = readRecipe()

  assert.equal(recipe.id, 'countries')
  assert.equal(
    recipe.target.url,
    'https://www.scrapethissite.com/pages/simple/',
  )
  assert.deepEqual(recipe.storage.columns, [
    'country',
    'capital',
    'population',
    'area',
  ])
  for (const column of recipe.storage.columns) {
    assert.ok(
      recipe.extract.selectors[column] !== undefined,
      `recipe selector missing for "${column}"`,
    )
  }

  const workDir = await mkdtemp(join(tmpdir(), 'countries-recipe-'))
  try {
    const registry = createToolRegistry()
    createCrawlerPlugin({
      cwd: workDir,
      fixtureDir: FIXTURES_DIR,
    }).register(registry)

    const session = createSessionStore().create({
      title: 'recipe countries',
      cwd: workDir,
    })
    const agent = createAgent({
      name: 'Countries Recipe Agent',
      instructions: 'Follow recipes/countries.json and produce countries.csv.',
      provider: 'countries-recipe',
      model: 'scripted',
      llm: createLlmRuntime([
        createScriptedLlmAdapter(
          'countries-recipe',
          createCountriesScript(recipe),
        ),
      ]),
      scope: createScope('countries-recipe'),
      tools: registry,
      session,
      maxSteps: 6,
      cwd: workDir,
    })

    const result = await agent.run('按 recipe #3 生成 countries.csv')

    assert.equal(result.status, 'completed')
    assert.match(result.response, /countries\.csv/)
    assert.match(result.response, /共 250 行/)

    const csv = await readFile(join(workDir, recipe.storage.path), 'utf8')
    const lines = csv.split('\r\n').filter((line) => line.length > 0)
    assert.equal(lines.length, 251, 'one header + 250 data rows')
    assert.equal(lines[0], 'country,capital,population,area')
    assert.equal(lines[1], 'Andorra,Andorra la Vella,84000,468.0')
    assert.equal(lines[250], 'Zimbabwe,Harare,11651858,390580.0')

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
