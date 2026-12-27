/**
 * Offline preset tests: default TUI preset mounts web-search + web-fetch,
 * and the runtime registry reflects the same capability set. No network/key.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { parseArgs, resolveConfig } from '../../src/app/config'
import { getPreset } from '../../src/app/presets'
import { createRuntime } from '../../src/app/runtime'
import { createToolRegistry } from '../../src/core/tools'

const EXPECTED_TOOLS = ['web-search', 'web-fetch'] as const

void test('default preset registers web-search and web-fetch in runtime', () => {
  const preset = getPreset('default')
  assert.equal(preset.id, 'default')
  assert.ok(preset.tools.length >= 2)

  const registry = createToolRegistry()
  const disposers = preset.tools.map((factory) => factory().register(registry))
  for (const tool of EXPECTED_TOOLS) {
    assert.equal(registry.has(tool), true, `preset must expose ${tool}`)
  }
  for (const dispose of [...disposers].reverse()) dispose()

  const config = resolveConfig(parseArgs(['--preset', 'default']))
  assert.equal(config.preset, 'default')

  const runtime = createRuntime({
    mode: 'interactive',
    provider: 'scripted',
    model: 'scripted-chat',
    preset: 'default',
  })
  for (const tool of EXPECTED_TOOLS) {
    assert.equal(runtime.tools.has(tool), true, `runtime must register ${tool}`)
  }
})
