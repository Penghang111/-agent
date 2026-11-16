/**
 * Offline websearch tests.
 *
 * The fixture is a real Hacker News Algolia response captured on 2026-11-16
 * (`query=TypeScript&tags=story&hitsPerPage=5`). No network or API key is used.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  createWebsearchTool,
  parseHackerNewsSearchResponse,
} from '../plugins/tools/websearch'
import { createToolRegistry } from '../core/tools'

const FIXTURE_PATH = join(__dirname, '../../fixtures/websearch/sample.json')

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

void test('websearch tool registers through createToolRegistry', () => {
  const tool = createWebsearchTool()
  assert.equal(tool.name, 'websearch')
  assert.match(tool.description, /Search public web sources/)
  assert.deepEqual(tool.parameters['required'], ['query'])

  const registry = createToolRegistry([tool])
  assert.equal(registry.has('websearch'), true)
  assert.equal(registry.get('websearch')?.name, 'websearch')
})
