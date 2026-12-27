/**
 * Queue dispatch.
 *
 * Keeps two input queues and one driver promise, then delegates the whole
 * turn/step lifecycle to `AgentLoop`. Durable observability comes from
 * `session.onEvent()`; there is no separate agent event layer.
 */

import { createAgentLoop } from '../agent-loop'
import type { AgentEventSink, AgentLoop, AgentLoopInput } from '../agent-loop'
import { createSession } from '../session'
import type { Session } from '../session'
import { projectTurnRequest } from './projection'
import type {
  Agent,
  AgentRunResult,
  AgentStatus,
  QueuedInput,
} from './runtime-types'
import type { AgentConfig } from './types'

const SILENT_EVENTS: AgentEventSink = {
  emit: () => undefined,
}

/** Concrete agent returned by `createAgent()`. */
export class RuntimeAgent implements Agent {
  readonly session: Session
  private readonly config: AgentConfig
  private readonly name: string
  private readonly loop: AgentLoop = createAgentLoop()
  private readonly nextTurn: QueuedInput[] = []
  private readonly nextStep: QueuedInput[] = []
  private driver: Promise<void> | undefined
  private running = false
  private abortController: AbortController | undefined
  private lastResult: AgentRunResult = { response: '', status: 'failed' }

  constructor(config: AgentConfig) {
    this.config = config
    this.name = config.name?.trim() || 'agent'
    this.session = config.session ?? createSession({ cwd: config.cwd })
  }

  get status(): AgentStatus {
    return this.running ? 'running' : 'idle'
  }

  followup(content: string): void {
    this.enqueue(content, 'user', 'next-turn', true)
  }

  steer(content: string): void {
    this.enqueue(content, 'steer', 'next-step', true)
  }

  inject(content: string): void {
    this.enqueue(content, 'inject', 'next-step', false)
  }

  cancel(reason = 'Agent cancelled'): void {
    this.nextTurn.length = 0
    this.nextStep.length = 0
    this.abortController?.abort(new Error(reason))
  }

  async whenIdle(): Promise<void> {
    while (this.driver !== undefined) await this.driver
  }

  async run(prompt: string): Promise<AgentRunResult> {
    this.followup(prompt)
    await this.whenIdle()
    return this.lastResult
  }

  private enqueue(
    content: string,
    source: AgentLoopInput['source'],
    queue: 'next-turn' | 'next-step',
    wake: boolean,
  ): void {
    const text = content.trim()
    if (text.length === 0) throw new Error('Agent input must not be empty')
    const item: QueuedInput = { content: text, source }
    if (queue === 'next-turn') this.nextTurn.push(item)
    else this.nextStep.push(item)
    if (wake) this.wake()
  }

  private wake(): void {
    if (this.driver !== undefined) return
    this.driver = this.drive()
      .catch(() => {
        this.lastResult = { response: '', status: 'failed' }
      })
      .finally(() => {
        this.driver = undefined
        // A followup can arrive while the driver is settling.
        if (this.hasQueuedInput()) this.wake()
      })
  }

  private async drive(): Promise<void> {
    this.running = true
    try {
      while (this.hasQueuedInput()) {
        const initialInputs = this.takeInitialInputs()
        if (initialInputs.length === 0) break

        const controller = new AbortController()
        this.abortController = controller
        try {
          const result = await this.loop.runTurn(
            projectTurnRequest({
              config: this.config,
              session: this.session,
              agentName: this.name,
              initialInputs,
              claimStepInputs: () => this.nextStep.splice(0),
              signal: controller.signal,
              events: SILENT_EVENTS,
            }),
          )
          this.lastResult = { response: result.response, status: result.status }
        } finally {
          this.abortController = undefined
        }
      }
    } finally {
      this.running = false
    }
  }

  private hasQueuedInput(): boolean {
    return this.nextTurn.length > 0 || this.nextStep.length > 0
  }

  private takeInitialInputs(): AgentLoopInput[] {
    const first = this.nextTurn.shift()
    const inputs = first === undefined ? [] : [first]
    inputs.push(...this.nextStep.splice(0))
    return inputs
  }
}

/** Create a queue-backed agent. */
export function createAgent(config: AgentConfig): Agent {
  return new RuntimeAgent(config)
}
