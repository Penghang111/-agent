/**
 * Offline file tool tests using a temporary project root. The real project
 * files and .env are never touched.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFilePlugin } from '../../../src/plugins/file'
import type {
  ReadFileOutput,
  WriteFileOutput,
} from '../../../src/plugins/file'
import { createToolRegistry } from '../../../src/core/tools'
import { createTestContext, runTool } from '../crawler/helpers'

void test('file tools read/truncate and write inside the temp root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-tool-test-'))
  try {
    const registry = createToolRegistry()
    createFilePlugin({
      rootDir: root,
      maxReadChars: 20,
      maxReadCharsLimit: 100,
      maxFileBytes: 2000,
    }).register(registry)
    const ctx = createTestContext()

    await writeFile(join(root, 'config.json'), 'x'.repeat(30), 'utf8')
    const read = await runTool<ReadFileOutput>(
      registry.require('read_file'),
      { path: 'config.json' },
      ctx,
    )
    assert.equal(read.path, 'config.json')
    assert.equal(read.content.length, 20)
    assert.equal(read.truncated, true)

    const write = await runTool<WriteFileOutput>(
      registry.require('write_file'),
      { path: 'notes.md', content: 'hello' },
      ctx,
    )
    assert.equal(write.path, 'notes.md')
    assert.equal(write.bytes, 5)
    assert.equal(write.created, true)

    const overwrite = await runTool<WriteFileOutput>(
      registry.require('write_file'),
      { path: 'notes.md', content: 'hello again' },
      ctx,
    )
    assert.equal(overwrite.created, false)
    assert.equal(overwrite.bytes, 11)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('file tools reject path escapes, sensitive names and extensions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-tool-test-'))
  try {
    const registry = createToolRegistry()
    createFilePlugin({ rootDir: root }).register(registry)
    const read = registry.require('read_file')
    const write = registry.require('write_file')
    const ctx = createTestContext()

    await writeFile(join(root, '.env'), 'SECRET=1', 'utf8')
    await writeFile(join(root, 'api-key.json'), '{}', 'utf8')
    await writeFile(join(root, 'secret.md'), 'secret', 'utf8')

    for (const path of [
      '../outside.txt',
      '/etc/passwd',
      '.env',
      'api-key.json',
      'secret.md',
      'token.txt',
      'credentials.json',
      'password.md',
    ]) {
      await assert.rejects(
        read.execute({ path }, ctx),
        /escape|sensitive|not allowed/,
        path,
      )
    }

    await assert.rejects(
      write.execute({ path: '.env', content: 'x' }, ctx),
      /sensitive|not allowed/,
    )
    await assert.rejects(
      write.execute({ path: 'notes.xml', content: 'x' }, ctx),
      /extension/,
    )
    await assert.rejects(
      write.execute({ path: 'missing/notes.md', content: 'x' }, ctx),
      /parent directory/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

void test('read_file rejects files over the byte cap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-tool-test-'))
  try {
    const registry = createToolRegistry()
    createFilePlugin({ rootDir: root, maxFileBytes: 10 }).register(registry)
    await writeFile(join(root, 'large.txt'), 'x'.repeat(20), 'utf8')

    await assert.rejects(
      registry.require('read_file').execute(
        { path: 'large.txt' },
        createTestContext(),
      ),
      /larger than 10 bytes/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
