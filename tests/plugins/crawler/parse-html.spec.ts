/**
 * Offline `parse_html` tests against a local fixture. No network.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createParseHtmlTool } from '../../../src/plugins/crawler'
import type { ParseHtmlOutput } from '../../../src/plugins/crawler'
import { runTool } from './helpers'

const FIXTURE_PATH = join(__dirname, '../../../fixtures/crawler/sample.html')
const HTML = readFileSync(FIXTURE_PATH, 'utf8')
const tool = createParseHtmlTool()

void test('parse_html extracts text, attributes, entities and regex groups', async () => {
  const output = await runTool<ParseHtmlOutput>(tool, {
    html: HTML,
    selectors: {
      title: 'h1.title',
      link: 'a.link@href',
      description: 'meta[name=description]@content',
      price: { selector: 'span.price', pattern: '\\$([0-9.]+)' },
    },
  })

  assert.deepEqual(output.fields, {
    title: 'First & Best',
    link: '/items/1',
    description: 'Offline fixture for parse_html & friends',
    price: '10.50',
  })
})

void test('parse_html supports all/missing values and simple attribute selectors', async () => {
  const output = await runTool<ParseHtmlOutput>(tool, {
    html: HTML,
    selectors: {
      titles: { selector: 'h1.title', all: true },
      missing: '.does-not-exist',
      missingAll: { selector: '.does-not-exist', all: true },
      second: { selector: 'article[data-id="2"]', pattern: 'Second Item' },
      firstClass: { selector: '.featured', attribute: 'data-id' },
      catalog: '#catalog',
    },
  })

  assert.deepEqual(output.fields['titles'], ['First & Best', 'Second Item'])
  assert.equal(output.fields['missing'], null)
  assert.deepEqual(output.fields['missingAll'], [])
  assert.equal(output.fields['second'], 'Second Item')
  assert.equal(output.fields['firstClass'], '1')
  assert.match(String(output.fields['catalog']), /First & Best/)
})

void test('parse_html applies group 0 and returns null when a regex misses', async () => {
  const output = await runTool<ParseHtmlOutput>(tool, {
    html: HTML,
    selectors: {
      whole: { selector: 'span.price', pattern: '\\$\\d+', group: 0 },
      noMatch: { selector: 'span.price', pattern: 'EUR' },
    },
  })

  assert.equal(output.fields['whole'], '$10')
  assert.equal(output.fields['noMatch'], null)
})

void test('parse_html explicitly rejects unsupported selectors', async () => {
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { bad: 'article > h1' },
    }),
    /does not support selector/,
  )
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { bad: 'div p' },
    }),
    /does not support selector/,
  )
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { bad: 'h1:first-child' },
    }),
    /does not support selector/,
  )
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { bad: '*' },
    }),
    /does not support selector/,
  )
})

void test('parse_html validates html, selectors and rule objects', async () => {
  await assert.rejects(
    runTool(tool, { html: '', selectors: { title: 'h1' } }),
    /non-empty "html"/,
  )
  await assert.rejects(
    runTool(tool, { html: HTML, selectors: {} }),
    /at least one selector/,
  )
  await assert.rejects(
    runTool(tool, { html: HTML, selectors: { title: 42 } }),
    /must be a string or an object/,
  )
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { title: { selector: 'h1', pattern: '(' } },
    }),
    /invalid pattern/,
  )
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { title: { selector: 'h1', group: -1 } },
    }),
    /non-negative integer/,
  )
  await assert.rejects(
    runTool(tool, {
      html: HTML,
      selectors: { title: { selector: 'h1', all: 'yes' } },
    }),
    /must be a boolean/,
  )
})
