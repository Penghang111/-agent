/**
 * Offline websearch tool/plugin tests.
 *
 * The fixture is a real Hacker News Algolia response captured on 2026-11-16
 * (`query=TypeScript&tags=story&hitsPerPage=5`). No network or API key is used.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createToolRegistry } from '../../../src/core/tools'
import {
  createWebsearchPlugin,
  parseHackerNewsSearchResponse,
} from '../../../src/plugins/websearch'
import type { SearchBackend } from '../../../src/plugins/websearch'

const FIXTURE_PATH = join(__dirname, '../../../fixtures/websearch/sample.json')

void test('websearch parser extracts title/url/snippet from the fixture', () => {
  const results = parseHackerNewsSearchResponse(readFileSync(FIXTURE_PATH, 'utf8'))

  assert.equal(results.length, 5)
  for (const result of results) {
    assert.ok(result.title.length > 0, 'title must not be empty')
    assert.match(result.url, /^https?:\/\//, 'url must be absolute')
    assert.ok(result.snippet.length > 0, 'snippet must not be empty')
    assert.equal(/<[^>]+>/.test(result.snippet), false, 'snippet must be plain text')
  }

  const first = results[0]
  assert.ok(first !== undefined)
  assert.equal(first.title, 'A 10x Faster TypeScript')
  assert.equal(
    first.url,
    'https://devblogs.microsoft.com/typescript/typescript-native-port/',
  )
})

void test('websearch parser rejects malformed payloads without crashing the process', () => {
  assert.throws(
    () => parseHackerNewsSearchResponse('not json'),
    /malformed JSON/,
  )
  assert.throws(
    () => parseHackerNewsSearchResponse('{"hits":"nope"}'),
    /unexpected response shape/,
  )
})

void test('websearch plugin registers only query/limit parameters', () => {
  const backend: SearchBackend = {
    name: 'fixture',
    async search() {
      return []
    },
  }
  const plugin = createWebsearchPlugin({ backend })
  assert.equal(plugin.name, 'websearch')
  assert.equal(plugin.tool.name, 'websearch')
  assert.match(plugin.tool.description, /Search public web sources/)
  assert.deepEqual(plugin.tool.parameters['required'], ['query'])

  const properties = plugin.tool.parameters['properties']
  assert.ok(typeof properties === 'object' && properties !== null)
  assert.deepEqual(Object.keys(properties as Record<string, unknown>).sort(), [
    'limit',
    'query',
  ])
  assert.equal(
    (properties as Record<string, unknown>)['provider'],
    undefined,
    'provider must not be a model-selectable parameter',
  )

  const registry = createToolRegistry()
  const dispose = plugin.register(registry)
  assert.equal(registry.has('websearch'), true)
  assert.equal(registry.get('websearch')?.name, 'websearch')
  dispose()
  assert.equal(registry.has('websearch'), false)
})
