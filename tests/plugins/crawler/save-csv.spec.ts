/**
 * Offline `save_csv` tests. Each test writes into a fresh temp directory.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSaveCsvTool } from '../../../src/plugins/crawler'
import type { SaveCsvOutput } from '../../../src/plugins/crawler'
import { createTestContext, runTool } from './helpers'

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'crawler-csv-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

void test('save_csv writes object rows with RFC 4180 quoting', async () => {
  await withTempDir(async (dir) => {
    const tool = createSaveCsvTool({ cwd: dir })
    const output = await runTool<SaveCsvOutput>(tool, {
      rows: [
        {
          name: 'Alice',
          note: 'hello, world',
          quote: 'say "hi"',
          lines: 'a\nb',
        },
        { name: 'Bob' },
      ],
      path: 'out/items.csv',
    })

    const content = await readFile(join(dir, 'out/items.csv'), 'utf8')
    assert.equal(
      content,
      'name,note,quote,lines\r\n' +
        'Alice,"hello, world","say ""hi""","a\nb"\r\n' +
        'Bob,,,\r\n',
    )
    assert.equal(output.path, join(dir, 'out/items.csv'))
    assert.equal(output.rows, 2)
    assert.deepEqual(output.columns, ['name', 'note', 'quote', 'lines'])
    assert.equal(output.bytes, Buffer.byteLength(content, 'utf8'))
  })
})

void test('save_csv writes positional rows with explicit columns and delimiter', async () => {
  await withTempDir(async (dir) => {
    const tool = createSaveCsvTool({ cwd: dir })
    const output = await runTool<SaveCsvOutput>(tool, {
      rows: [
        [1, 'x;y'],
        [2, 'z'],
      ],
      path: 'items.csv',
      columns: ['id', 'value'],
      delimiter: ';',
    })

    const content = await readFile(join(dir, 'items.csv'), 'utf8')
    assert.equal(content, 'id;value\r\n1;"x;y"\r\n2;z\r\n')
    assert.equal(output.rows, 2)
    assert.deepEqual(output.columns, ['id', 'value'])
  })
})

void test('save_csv omits the header for positional rows without columns', async () => {
  await withTempDir(async (dir) => {
    const tool = createSaveCsvTool({ cwd: dir })
    const output = await runTool<SaveCsvOutput>(tool, {
      rows: [
        [1, 2],
        [3, 4],
      ],
      path: 'matrix.csv',
    })

    const content = await readFile(join(dir, 'matrix.csv'), 'utf8')
    assert.equal(content, '1,2\r\n3,4\r\n')
    assert.deepEqual(output.columns, [])
  })
})

void test('save_csv validates input and respects cancellation', async () => {
  await withTempDir(async (dir) => {
    const tool = createSaveCsvTool({ cwd: dir })

    await assert.rejects(
      runTool(tool, { rows: [{ a: 1 }], path: '' }),
      /non-empty "path"/,
    )
    await assert.rejects(
      runTool(tool, { rows: 'nope', path: 'x.csv' }),
      /"rows" array/,
    )
    await assert.rejects(
      runTool(tool, {
        rows: [{ a: 1 }, [2]],
        path: 'x.csv',
      }),
      /all be objects or all be arrays/,
    )
    await assert.rejects(
      runTool(tool, {
        rows: [[1]],
        path: 'x.csv',
        columns: ['a', 'a'],
      }),
      /duplicate column/,
    )
    await assert.rejects(
      runTool(tool, {
        rows: [[1]],
        path: 'x.csv',
        columns: ['a'],
        delimiter: ';;',
      }),
      /single character/,
    )
    await assert.rejects(
      runTool(tool, {
        rows: [[1]],
        path: 'x.csv',
        includeHeader: true,
      }),
      /needs "columns"/,
    )

    const aborted = new AbortController()
    aborted.abort(new Error('stop writing'))
    await assert.rejects(
      runTool(
        tool,
        { rows: [{ a: 1 }], path: 'x.csv' },
        createTestContext(aborted.signal),
      ),
      /stop writing/,
    )
  })
})
