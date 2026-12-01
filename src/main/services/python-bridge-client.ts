import { EventEmitter } from 'events'
import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync } from 'fs'
import { join } from 'path'
import {
  BRIDGE_PROTOCOL_VERSION,
  BridgeEventSchema,
  BridgeRequest,
  BridgeResponseSchema
} from '@shared/contracts/events'
import { EventDispatcher } from './event-dispatcher'

interface PendingRpc {
  resolve: (result: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

export interface PythonBridgeClientOptions {
  getBridgePythonPath: () => string
  scriptPath?: string
  dispatcher: EventDispatcher
  startupTimeoutMs?: number
}

export class PythonBridgeClient extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private pending = new Map<string, PendingRpc>()
  private startingPromise: Promise<void> | null = null
  private shuttingDown = false
  private ready = false
  private readonly startupTimeoutMs: number
  private readonly getBridgePythonPath: () => string
  private readonly customScriptPath?: string
  private readonly dispatcher: EventDispatcher

  constructor(options: PythonBridgeClientOptions) {
    super()
    this.getBridgePythonPath = options.getBridgePythonPath
    this.customScriptPath = options.scriptPath
    this.dispatcher = options.dispatcher
    this.startupTimeoutMs = options.startupTimeoutMs ?? 8000
  }

  isRunning(): boolean {
    return Boolean(this.proc && this.ready && !this.proc.killed)
  }

  private resolveScriptPath(): string {
    if (this.customScriptPath) return this.customScriptPath
    const prodPath = join(process.resourcesPath || '', 'python', 'bridge.py')
    if (existsSync(prodPath)) return prodPath
    return join(process.cwd(), 'resources', 'python', 'bridge.py')
  }

  async ensureStarted(): Promise<void> {
    if (this.isRunning()) return
    if (this.startingPromise) return this.startingPromise

    this.startingPromise = this.spawnBridge()
    try {
      await this.startingPromise
    } finally {
      this.startingPromise = null
    }
  }

  private async spawnBridge(): Promise<void> {
    const bridgePython = this.getBridgePythonPath()
    if (!existsSync(bridgePython)) {
      throw new Error(`Bridge Python not found at ${bridgePython}`)
    }
    const scriptPath = this.resolveScriptPath()
    if (!existsSync(scriptPath)) {
      throw new Error(`Bridge script not found at ${scriptPath}`)
    }

    const proc = spawn(bridgePython, ['-u', scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.proc = proc
    this.buffer = ''
    this.ready = false
    this.shuttingDown = false

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      if (this.proc === proc) this.handleStdout(chunk)
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      this.emit('stderr', chunk.toString('utf8'))
    })
    // Write failures surface through the exit handler
    proc.stdin.on('error', () => {})

    await new Promise<void>((resolve, reject) => {
      const ended = (reason: string): void => {
        if (this.proc !== proc) return
        const wasReady = this.ready
        this.proc = null
        this.ready = false
        clearTimeout(timer)
        this.off('bridge_ready', onReady)
        reject(new Error(reason))
        for (const rpc of this.pending.values()) {
          clearTimeout(rpc.timer)
          rpc.reject(new Error(reason))
        }
        this.pending.clear()
        if (wasReady && !this.shuttingDown) this.emit('exit', { reason })
      }
      const onReady = (): void => {
        clearTimeout(timer)
        this.ready = true
        resolve()
      }
      const timer = setTimeout(() => {
        ended('Timed out waiting for Python bridge to start')
        proc.kill('SIGKILL')
      }, this.startupTimeoutMs)
      this.once('bridge_ready', onReady)
      proc.on('error', (err) => ended(`Python bridge could not start: ${err.message}`))
      proc.on('exit', (code, signal) =>
        ended(`Python bridge exited (code=${code}, signal=${signal})`)
      )
    })
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        continue
      }

      const resp = BridgeResponseSchema.safeParse(parsed)
      if (resp.success) {
        const rpc = this.pending.get(resp.data.requestId)
        if (rpc) {
          this.pending.delete(resp.data.requestId)
          clearTimeout(rpc.timer)
          if (resp.data.ok) {
            rpc.resolve(resp.data.result)
          } else {
            rpc.reject(new Error(resp.data.error || 'Bridge RPC failed'))
          }
        }
        continue
      }

      const evt = BridgeEventSchema.safeParse(parsed)
      if (evt.success) {
        if (evt.data.event === 'bridge_ready') {
          this.emit('bridge_ready')
        } else {
          this.dispatcher.dispatchBridgeEvent(evt.data)
        }
      }
    }
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 30_000
  ): Promise<T> {
    await this.ensureStarted()
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('Python bridge stdin is not writable')
    }

    const requestId = randomUUID()
    const payload: BridgeRequest = {
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      requestId,
      method,
      ...(sessionId ? { sessionId } : {}),
      ...(params ? { params } : {})
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error(`Bridge RPC '${method}' timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending.set(requestId, {
        resolve: (val) => resolve(val as T),
        reject,
        timer
      })

      this.proc!.stdin.write(JSON.stringify(payload) + '\n')
    })
  }

  async shutdown(): Promise<void> {
    if (!this.proc) return
    this.shuttingDown = true
    try {
      await this.request('shutdown_all', {}, undefined, 8000)
    } catch {
      // ignore during shutdown
    }
    if (this.proc) {
      this.proc.kill()
      this.proc = null
      this.ready = false
    }
  }
}
