/**
 * Offline `load_fixture` tests. Reads only the repo fixtures directory.
 */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { createLoadFixtureTool } from '../../../src/plugins/crawler'
import type { LoadFixtureOutput } from '../../../src/plugins/crawler'
import { runTool } from './helpers'

const FIXTURES_DIR = join(__dirname, '../../../fixtures')

void test('load_fixture reads a UTF-8 sample from the configured root', async () => {
  const tool = createLoadFixtureTool({ fixtureDir: FIXTURES_DIR })
  const output = await runTool<LoadFixtureOutput>(tool, {
    name: 'crawler/sample.html',
  })

  assert.equal(output.name, 'crawler/sample.html')
  assert.equal(output.path, join(FIXTURES_DIR, 'crawler/sample.html'))
  assert.equal(output.mediaType, 'text/html')
  assert.match(output.content, /First &amp; Best/)
  assert.equal(output.bytes, Buffer.byteLength(output.content, 'utf8'))
})

void test('load_fixture rejects absolute paths and directory escapes', async () => {
  const tool = createLoadFixtureTool({ fixtureDir: FIXTURES_DIR })

  await assert.rejects(
    runTool(tool, { name: join(FIXTURES_DIR, 'crawler/sample.html') }),
    /must be relative/,
  )
  await assert.rejects(
    runTool(tool, { name: '../package.json' }),
    /must stay inside/,
  )
  await assert.rejects(
    runTool(tool, { name: 'crawler/../../package.json' }),
    /must stay inside/,
  )
  await assert.rejects(
    runTool(tool, { name: '' }),
    /non-empty "name"/,
  )
})

void test('load_fixture reports missing files and directories readably', async () => {
  const tool = createLoadFixtureTool({ fixtureDir: FIXTURES_DIR })

  await assert.rejects(
    runTool(tool, { name: 'crawler/nope.html' }),
    /not found under/,
  )
  await assert.rejects(
    runTool(tool, { name: 'crawler' }),
    /not a regular file/,
  )
})

void test('load_fixture enforces the configured size cap', async () => {
  const tool = createLoadFixtureTool({
    fixtureDir: FIXTURES_DIR,
    maxFixtureBytes: 10,
  })

  await assert.rejects(
    runTool(tool, { name: 'crawler/sample.html' }),
    /above the 10-byte limit/,
  )
})
