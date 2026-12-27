/**
 * Offline shell tool tests. Commands are whitelisted read-only operations or
 * immediate rejections; no network and no project file changes.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createShellTool, SHELL_CWD } from '../../../src/plugins/shell'
import type { ShellOutput } from '../../../src/plugins/shell'
import { createTestContext, runTool } from '../crawler/helpers'

void test('shell runs whitelisted commands in the locked project cwd', async () => {
  const tool = createShellTool()
  const ctx = createTestContext()

  const pwd = await runTool<ShellOutput>(tool, { command: 'pwd' }, ctx)
  assert.equal(pwd.exitCode, 0)
  assert.equal(pwd.stdout.trim(), SHELL_CWD)
  assert.equal(pwd.truncated, false)

  const git = await runTool<ShellOutput>(
    tool,
    { command: 'git status --short' },
    ctx,
  )
  assert.equal(git.exitCode, 0)
})

void test('shell rejects dangerous programs, subcommands and metacharacters', async () => {
  const tool = createShellTool()
  const ctx = createTestContext()

  for (const command of [
    'rm -rf /root/agent-harness',
    'sudo ls',
    'curl https://example.com',
    'sh -c "echo hi"',
    'git push',
    'npm install',
    'cat /etc/passwd',
    'ls ../',
    'git log; id',
    'node -e "console.log(1) || 2"',
  ]) {
    await assert.rejects(tool.execute({ command }, ctx), command)
  }
})

void test('shell truncates each stream and reports timeout', async () => {
  const ctx = createTestContext()

  const truncating = createShellTool({ maxOutputChars: 10 })
  const long = await runTool<ShellOutput>(
    truncating,
    { command: 'node -e "console.log(12345678901234567890)"' },
    ctx,
  )
  assert.equal(long.exitCode, 0)
  assert.equal(long.stdout.length, 10)
  assert.equal(long.truncated, true)

  const timeoutTool = createShellTool({ timeoutMs: 50 })
  const slow = await runTool<ShellOutput>(
    timeoutTool,
    { command: 'node -e "setTimeout(function(){}, 30000)"' },
    ctx,
  )
  assert.equal(slow.exitCode, 124)
})

void test('shell honors an already-aborted ctx.signal', async () => {
  const tool = createShellTool()
  const controller = new AbortController()
  controller.abort(new Error('cancelled by test'))

  await assert.rejects(
    tool.execute({ command: 'pwd' }, createTestContext(controller.signal)),
    /cancelled by test/,
  )
})
