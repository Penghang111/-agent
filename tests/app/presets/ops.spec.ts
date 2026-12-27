/**
 * Ops preset isolation: ops mounts shell + controlled file tools, while the
 * default demo preset stays exactly as it was.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { getPreset } from '../../../src/app/presets'
import { createToolRegistry } from '../../../src/core/tools'

const DEFAULT_TOOLS = ['web-search', 'web-fetch']

void test('ops preset has exactly shell/read_file/write_file; default stays isolated', () => {
  const ops = getPreset('ops')
  assert.equal(ops.id, 'ops')
  assert.equal(ops.tools.length, 2, 'shell plugin + file plugin factories')
  assert.match(ops.persona ?? '', /never touch \.env/)
  assert.match(ops.prompt ?? '', /改前先看/)

  const opsRegistry = createToolRegistry()
  for (const factory of ops.tools) {
    factory().register(opsRegistry)
  }
  assert.deepEqual(
    opsRegistry.list().map((tool) => tool.name),
    ['shell', 'read_file', 'write_file'],
  )

  const defaultPreset = getPreset('default')
  const defaultRegistry = createToolRegistry()
  for (const factory of defaultPreset.tools) {
    factory().register(defaultRegistry)
  }
  assert.deepEqual(
    defaultRegistry.list().map((tool) => tool.name),
    DEFAULT_TOOLS,
    'default TUI preset must expose only web-search + web-fetch',
  )
  for (const forbidden of ['shell', 'read_file', 'write_file']) {
    assert.equal(defaultRegistry.has(forbidden), false)
  }
})
