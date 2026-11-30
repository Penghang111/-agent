/**
 * `shell` tool — narrow, read-only operations for project inspection.
 *
 * Uses child_process.execFile (never shell:true), a fixed cwd and a tiny
 * program/argument whitelist. Shell metacharacters and path escapes are
 * rejected before execution.
 */

import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { defineTool } from '../../core/tools'
import type { ToolDefinition, ToolRegistry } from '../../core/tools'
import { throwIfAborted } from '../../utils'

export const SHELL_TOOL_NAME = 'shell'
export const SHELL_CWD = '/root/agent-harness'
export const DEFAULT_SHELL_TIMEOUT_MS = 10_000
export const DEFAULT_SHELL_MAX_OUTPUT_CHARS = 8_000

const ALLOWED_PROGRAMS = new Set([
  'git',
  'npm',
  'node',
  'ls',
  'pwd',
  'cat',
  'grep',
  'head',
])

const FORBIDDEN_PROGRAMS = new Set([
  'rm',
  'rmdir',
  'mv',
  'cp',
  'sudo',
  'su',
  'chmod',
  'chown',
  'kill',
  'curl',
  'wget',
  'ssh',
  'vi',
  'vim',
  'nano',
  'tee',
  'sh',
  'bash',
  'python',
])

const GIT_SUBCOMMANDS = new Set(['status', 'log', 'diff', 'branch'])
const FORBIDDEN_CHARS = /[;|&><$`\r\n]/

export const SHELL_DESCRIPTION =
  'Read-only operations for inspecting the project: git status/log/diff/branch, ' +
  'npm test or npm run build, and node/ls/pwd/cat/grep/head. Commands run ' +
  'without a shell in /root/agent-harness. It cannot write files, run ' +
  'destructive commands, use shell metacharacters, or access paths outside the ' +
  'project. Use it for checking git state, running the test/build command, or ' +
  'reading a file; do not use it to modify project files.'

export interface ShellInput {
  readonly command: string
}

export interface ShellOutput {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
  readonly truncated: boolean
}

export interface ShellToolOptions {
  /** Defaults to 10s; exposed so offline timeout tests stay fast. */
  readonly timeoutMs?: number
  /** Per-stream cap; defaults to 8000 characters. */
  readonly maxOutputChars?: number
}

/** Create the `shell` tool. */
export function createShellTool(
  options: ShellToolOptions = {},
): ToolDefinition {
  const timeoutMs = positiveInteger(
    options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS,
    'timeoutMs',
  )
  const maxOutputChars = positiveInteger(
    options.maxOutputChars ?? DEFAULT_SHELL_MAX_OUTPUT_CHARS,
    'maxOutputChars',
  )

  return defineTool<ShellInput, ShellOutput>({
    name: SHELL_TOOL_NAME,
    description: SHELL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'A whitelisted read-only command, e.g. "git status --short".',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const raw = typeof input.command === 'string' ? input.command.trim() : ''
      if (raw.length === 0) throw new Error('shell requires a non-empty "command"')
      if (FORBIDDEN_CHARS.test(raw)) {
        throw new Error('shell rejects shell metacharacters (; | & > < $ `)')
      }

      const tokens = tokenize(raw)
      const program = tokens[0]
      if (program === undefined) throw new Error('shell command is empty')
      if (program.includes('/') || program.includes('\\')) {
        throw new Error('shell only accepts bare program names')
      }

      const lowerProgram = program.toLowerCase()
      if (FORBIDDEN_PROGRAMS.has(lowerProgram)) {
        throw new Error(`shell rejects program "${program}"`)
      }
      if (!ALLOWED_PROGRAMS.has(lowerProgram)) {
        throw new Error(`shell program "${program}" is not whitelisted`)
      }

      const args = tokens.slice(1)
      for (const arg of args) {
        if (
          FORBIDDEN_PROGRAMS.has(arg.toLowerCase()) ||
          arg.includes('\u0000')
        ) {
          throw new Error(`shell rejects argument "${arg}"`)
        }
        if (arg.includes('..') || isAbsolute(arg)) {
          throw new Error('shell rejects absolute paths and ".." path arguments')
        }
      }

      assertAllowedSubcommand(lowerProgram, args)
      throwIfAborted(ctx.signal)

      const result = await runExecFile(
        program,
        args,
        timeoutMs,
        ctx.signal,
      )
      throwIfAborted(ctx.signal)

      const stdout = result.stdout.slice(0, maxOutputChars)
      const stderr = result.stderr.slice(0, maxOutputChars)
      return {
        command: raw,
        stdout,
        stderr,
        exitCode: result.exitCode,
        truncated:
          result.stdout.length > maxOutputChars ||
          result.stderr.length > maxOutputChars,
      }
    },
  })
}

export function createShellPlugin(options: ShellToolOptions = {}): {
  readonly name: typeof SHELL_TOOL_NAME
  readonly tool: ToolDefinition
  register(registry: ToolRegistry): () => void
} {
  const tool = createShellTool(options)
  return {
    name: SHELL_TOOL_NAME,
    tool,
    register(registry) {
      return registry.register(tool)
    },
  }
}

function assertAllowedSubcommand(program: string, args: readonly string[]): void {
  if (program === 'git') {
    const subcommand = args[0]?.toLowerCase()
    if (subcommand === undefined || !GIT_SUBCOMMANDS.has(subcommand)) {
      throw new Error('git only allows status, log, diff and branch')
    }
    return
  }
  if (program === 'npm') {
    const first = args[0]?.toLowerCase()
    const second = args[1]?.toLowerCase()
    if (first === 'test') return
    if (first === 'run' && second === 'build') return
    throw new Error('npm only allows "npm test" and "npm run build"')
  }
}

interface ExecResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

function runExecFile(
  program: string,
  args: readonly string[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      program,
      [...args],
      {
        cwd: SHELL_CWD,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        shell: false,
        signal,
      },
      (error, stdout, stderr) => {
        if (signal.aborted) {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error('shell command aborted'),
          )
          return
        }
        if (error !== null && error.killed === true) {
          resolve({
            stdout: String(stdout),
            stderr: String(stderr),
            exitCode: 124,
          })
          return
        }
        const code =
          error === null
            ? 0
            : typeof error.code === 'number'
              ? error.code
              : 1
        resolve({
          stdout: String(stdout),
          stderr: String(stderr),
          exitCode: code,
        })
      },
    )
  })
}

/** Minimal quote-aware tokenizer; no variable/glob expansion. */
function tokenize(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? ''
    if (quote !== null) {
      if (char === quote) {
        quote = null
      } else if (char === '\\' && quote === '"') {
        index += 1
        current += command[index] ?? ''
      } else {
        current += char
      }
      started = true
      continue
    }

    if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (char === ' ' || char === '\t') {
      if (started) {
        tokens.push(current)
        current = ''
        started = false
      }
    } else if (char === '\\') {
      index += 1
      current += command[index] ?? ''
      started = true
    } else {
      current += char
      started = true
    }
  }

  if (quote !== null) throw new Error('shell command has an unterminated quote')
  if (started) tokens.push(current)
  return tokens
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`shell option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
