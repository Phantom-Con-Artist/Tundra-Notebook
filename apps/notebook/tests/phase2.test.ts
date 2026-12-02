import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'events'
import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { BridgeEvent } from '@shared/contracts/events'
import { EventDispatcher } from '../src/main/services/event-dispatcher'
import { ExecutionCoordinator } from '../src/main/services/execution-coordinator'
import { PersistenceService } from '../src/main/services/persistence-service'
import { PythonBridgeClient } from '../src/main/services/python-bridge-client'
import { SessionManager } from '../src/main/services/session-manager'

class FakeBridgeClient extends EventEmitter {
  public dispatched: Array<{ method: string; sessionId?: string; params?: Record<string, unknown> }> = []
  private dispatcher: EventDispatcher

  constructor(dispatcher: EventDispatcher) {
    super()
    this.dispatcher = dispatcher
  }

  isRunning(): boolean {
    return true
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<T> {
    this.dispatched.push({ method, sessionId, params })
    if (method === 'start_kernel') {
      this.dispatcher.dispatchBridgeEvent({
        protocolVersion: '1.0',
        kind: 'event',
        sessionId,
        event: 'kernel_status_changed',
        data: { status: 'idle', pid: 1234 }
      })
      return { pid: 1234, status: 'idle' } as T
    }
    return {} as T
  }

  async shutdown(): Promise<void> {}
}

class FakeUvManager {
  async ensureIpykernel(): Promise<boolean> {
    return true
  }
  async getPythonVersion(): Promise<string> {
    return '3.12.0'
  }
  getDefaultKernelPythonPath(): string {
    return '/usr/bin/python3'
  }
}

describe('Phase 2 — EventDispatcher', () => {
  it('translates bridge protocol events into normalized Tundra events', () => {
    const dispatcher = new EventDispatcher()
    const received: unknown[] = []
    dispatcher.on('event', (ev) => received.push(ev))

    const frame: BridgeEvent = {
      protocolVersion: '1.0',
      kind: 'event',
      sessionId: 'sess-a',
      event: 'execution_stream',
      data: { cellId: 'c1', name: 'stdout', text: 'hello\n' }
    }
    const ev = dispatcher.dispatchBridgeEvent(frame)
    expect(ev?.type).toBe('execution_stream')
    expect(received).toHaveLength(1)
  })
})

describe('Phase 2 — SessionManager & ExecutionCoordinator FIFO Queue', () => {
  it('maintains independent sessions and executes queued cells strictly FIFO per kernel', async () => {
    const persistence = new PersistenceService(':memory:')
    const dispatcher = new EventDispatcher()
    const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
    const fakeBridge = new FakeBridgeClient(dispatcher)
    const coordinator = new ExecutionCoordinator(
      sessions,
      fakeBridge as unknown as PythonBridgeClient,
      dispatcher,
      new FakeUvManager() as never
    )

    try {
      const sessA = sessions.getActiveSession()
      const sessB = sessions.createSession()
      expect(sessA.sessionId).not.toBe(sessB.sessionId)
      expect(sessions.listSessionIds()).toHaveLength(2)

      const cell1 = sessA.store.insertCell(0, 'code', 'print("first")')
      const cell2 = sessA.store.insertCell(1, 'code', 'print("second")')

      const p1 = coordinator.enqueueCell(sessA.sessionId, cell1.id)
      const p2 = coordinator.enqueueCell(sessA.sessionId, cell2.id)

      // Wait a tick for first execute to dispatch
      await new Promise((r) => setTimeout(r, 20))
      const execCalls1 = fakeBridge.dispatched.filter((d) => d.method === 'execute')
      expect(execCalls1).toHaveLength(1)
      expect(execCalls1[0].params?.cellId).toBe(cell1.id)
      expect(coordinator.getQueuedCount(sessA.sessionId)).toBe(1)

      // Complete cell1 -> cell2 should automatically dispatch next
      const execId1 = String(execCalls1[0].params?.executionId)
      dispatcher.dispatchBridgeEvent({
        protocolVersion: '1.0',
        kind: 'event',
        sessionId: sessA.sessionId,
        event: 'execution_stream',
        data: { cellId: cell1.id, name: 'stdout', text: 'first\n' }
      })
      dispatcher.dispatchBridgeEvent({
        protocolVersion: '1.0',
        kind: 'event',
        sessionId: sessA.sessionId,
        event: 'execution_completed',
        data: { cellId: cell1.id, executionId: execId1, status: 'ok', durationMs: 12 }
      })

      const out1 = await p1
      expect(out1).toHaveLength(1)

      await new Promise((r) => setTimeout(r, 20))
      const execCalls2 = fakeBridge.dispatched.filter((d) => d.method === 'execute')
      expect(execCalls2).toHaveLength(2)
      expect(execCalls2[1].params?.cellId).toBe(cell2.id)

      const execId2 = String(execCalls2[1].params?.executionId)
      dispatcher.dispatchBridgeEvent({
        protocolVersion: '1.0',
        kind: 'event',
        sessionId: sessA.sessionId,
        event: 'execution_completed',
        data: { cellId: cell2.id, executionId: execId2, status: 'ok', durationMs: 8 }
      })
      await p2

      // Verify cell metadata recorded execution duration
      expect(sessA.store.getCell(cell1.id)?.metadata.tundra?.durationMs).toBe(12)
      expect(sessA.store.getCell(cell2.id)?.metadata.tundra?.durationMs).toBe(8)
    } finally {
      sessions.disposeAll()
      persistence.close()
    }
  })
})

describe('Phase 2 — Live Multi-Kernel Python Bridge Integration', () => {
  const bridgePy = join(homedir(), '.tundra-notebook', 'bridge-env', 'bin', 'python')
  const kernelPy = join(homedir(), '.tundra-notebook', 'default-kernel', 'bin', 'python')
  const hasBootstrappedEnvs = existsSync(bridgePy) && existsSync(kernelPy)

  it.skipIf(!hasBootstrappedEnvs)(
    'runs two independent Python kernels with isolated namespaces, stdout/stderr, errors, and restart',
    async () => {
      const persistence = new PersistenceService(':memory:')
      const dispatcher = new EventDispatcher()
      const sessions = new SessionManager({ persistence, autosaveDelayMs: 0 })
      const bridge = new PythonBridgeClient({
        getBridgePythonPath: () => bridgePy,
        scriptPath: join(process.cwd(), 'resources', 'python', 'bridge.py'),
        dispatcher
      })
      const coordinator = new ExecutionCoordinator(
        sessions,
        bridge,
        dispatcher,
        new FakeUvManager() as never
      )

      try {
        const sessA = sessions.getActiveSession()
        const sessB = sessions.createSession()

        await coordinator.startKernel(sessA.sessionId, kernelPy)
        await coordinator.startKernel(sessB.sessionId, kernelPy)

        const cellA1 = sessA.store.insertCell(0, 'code', 'x = "from_A"\nprint(x)')
        const cellB1 = sessB.store.insertCell(0, 'code', 'x = "from_B"\nprint(x)')

        const [outA1, outB1] = await Promise.all([
          coordinator.enqueueCell(sessA.sessionId, cellA1.id),
          coordinator.enqueueCell(sessB.sessionId, cellB1.id)
        ])

        expect(JSON.stringify(outA1)).toContain('from_A')
        expect(JSON.stringify(outB1)).toContain('from_B')

        // Verify namespace isolation: Kernel A still sees x == "from_A"
        const cellA2 = sessA.store.insertCell(1, 'code', 'print("still", x)')
        const outA2 = await coordinator.enqueueCell(sessA.sessionId, cellA2.id)
        expect(JSON.stringify(outA2)).toContain('still from_A')

        // Verify exception capture
        const cellErr = sessA.store.insertCell(2, 'code', '1 / 0')
        const outErr = await coordinator.enqueueCell(sessA.sessionId, cellErr.id)
        expect(outErr.some((o) => o.output_type === 'error' && o.ename === 'ZeroDivisionError')).toBe(true)

        // Verify restart resets namespace
        await coordinator.restartKernel(sessA.sessionId)
        const cellAfterRestart = sessA.store.insertCell(3, 'code', 'print("x" in globals())')
        const outAfterRestart = await coordinator.enqueueCell(sessA.sessionId, cellAfterRestart.id)
        expect(JSON.stringify(outAfterRestart)).toContain('False')
      } finally {
        await coordinator.shutdownAll()
        sessions.disposeAll()
        persistence.close()
      }
    },
    30_000
  )

  it.skipIf(!hasBootstrappedEnvs)(
    'still runs cells, answers input() and completes after the kernel sits idle',
    async () => {
      const dispatcher = new EventDispatcher()
      const sessions = new SessionManager({ autosaveDelayMs: 0 })
      const bridge = new PythonBridgeClient({
        getBridgePythonPath: () => bridgePy,
        scriptPath: join(process.cwd(), 'resources', 'python', 'bridge.py'),
        dispatcher
      })
      const coordinator = new ExecutionCoordinator(sessions, bridge, dispatcher, new FakeUvManager() as never)
      const errors: string[] = []
      bridge.on('stderr', (t: string) => t.includes('[tundra-bridge]') && errors.push(t))
      dispatcher.on('event', (e) => {
        if (e.type === 'kernel_input_request') void coordinator.sendInputReply(e.sessionId, 'Bob')
      })
      try {
        const sess = sessions.getActiveSession()
        await coordinator.startKernel(sess.sessionId, kernelPy)
        const idle = () => new Promise((r) => setTimeout(r, 2600))
        await idle()
        const cell = sess.store.insertCell(0, 'code', "n = input('Who? ')\nprint('hi', n)")
        expect(JSON.stringify(await coordinator.enqueueCell(sess.sessionId, cell.id))).toContain('hi Bob')
        await idle()
        expect((await coordinator.inspectVariables(sess.sessionId)).map((v) => v.name)).toContain('n')
        expect((await coordinator.complete(sess.sessionId, 'prin', 4)).matches).toContain('print')
        expect(errors).toEqual([])
      } finally {
        await coordinator.shutdownAll()
        sessions.disposeAll()
      }
    },
    30_000
  )

  it('validates bridge.py compiles cleanly with python3', () => {
    execFileSync('python3', ['-m', 'py_compile', join(process.cwd(), 'resources', 'python', 'bridge.py')])
  })
})
