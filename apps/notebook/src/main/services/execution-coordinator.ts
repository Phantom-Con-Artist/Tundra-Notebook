import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { existsSync } from 'fs'
import { dirname } from 'path'
import type { TundraEvent } from '@shared/contracts/events'
import type {
  CellOutput,
  CompletionResult,
  KernelVariableInfo,
  KernelspecInfo,
  PackageMap
} from '@shared/types'
import type { KernelMemory, VariableDetail } from '@shared/memory'
import type { RemoteFolder, RemoteServer, ServerKernel } from '@shared/remote'
import type { RunStatus } from '@shared/discipline'
import { UvManager } from '../uvManager'
import { hashText } from './run-ledger'
import { EventDispatcher } from './event-dispatcher'
import { PythonBridgeClient } from './python-bridge-client'
import { SessionManager } from './session-manager'

/** What a cell with nothing to run ends with, when its turn comes. */
export const NOTHING_RAN: CellOutput[] = []

interface QueuedExecution {
  executionId: string
  sessionId: string
  cellId: string
  author: string
  /** Cells queued together; an error skips the rest. */
  batchId?: string
  /** The exact code sent to the kernel; set once the run starts. */
  code?: string
  resolve: (outputs: CellOutput[]) => void
  reject: (err: Error) => void
}

export interface RunStarted {
  runId: string
  sessionId: string
  cellId: string
  kernelLifeId: string
  code: string
  author: string
}

/** What one run wrote and deleted, as the kernel saw it. */
export interface NamesSeen {
  sessionId: string
  cellId: string
  runId: string
  written: string[]
  deleted: string[]
}

export interface RunFinished {
  runId: string
  sessionId: string
  cellId: string
  status: Exclude<RunStatus, 'running'>
  durationMs?: number
  outputs?: CellOutput[]
}

/** A server may take 90 s to make a kernel and the kernel 60 s to be ready. Giving up sooner would leave it running there. */
const REMOTE_START_MS = 170_000

export class ExecutionCoordinator extends EventEmitter {
  private activeBySession = new Map<string, QueuedExecution>()
  private queuesBySession = new Map<string, QueuedExecution[]>()
  private startsBySession = new Map<string, Promise<void>>()
  /** Where each notebook runs when not here. Holds keys, so only ever in memory. */
  private servers = new Map<string, RemoteServer>()
  /** Counts the kernels asked for, so that the last one asked for wins. */
  private choices = new Map<string, number>()

  constructor(
    private readonly sessions: SessionManager,
    private readonly bridge: PythonBridgeClient,
    private readonly dispatcher: EventDispatcher,
    private readonly uvManager: UvManager
  ) {
    super()

    this.dispatcher.on('event', (event: TundraEvent) => this.handleTundraEvent(event))
    // The address is a key, so it goes when its notebook does
    this.sessions.on('session_closed', (sessionId: string) => {
      this.servers.delete(sessionId)
      this.choices.delete(sessionId)
      this.failSessionExecutions(sessionId, 'The notebook was closed')
      this.queuesBySession.delete(sessionId)
    })
    this.bridge.on('exit', ({ reason }: { reason: string }) => this.handleBridgeCrash(reason))
  }

  getQueuedCount(sessionId: string): number {
    return this.queuesBySession.get(sessionId)?.length ?? 0
  }

  getQueuedCellIds(sessionId: string): string[] {
    return (this.queuesBySession.get(sessionId) ?? []).map((item) => item.cellId)
  }

  getActiveCellId(sessionId: string): string | null {
    return this.activeBySession.get(sessionId)?.cellId ?? null
  }

  getDefaultPythonPath(): string {
    return this.uvManager.getDefaultKernelPythonPath()
  }

  private finishRun(item: QueuedExecution, end: Pick<RunFinished, 'status' | 'durationMs' | 'outputs'>): void {
    if (item.code === undefined) return
    this.emit('run_finished', {
      runId: item.executionId,
      sessionId: item.sessionId,
      cellId: item.cellId,
      ...end
    } satisfies RunFinished)
  }

  private handleBridgeCrash(reason: string): void {
    for (const sessionId of this.sessions.listSessionIds()) {
      const sess = this.sessions.getSession(sessionId)
      if (!sess || sess.kernelStatus === 'disconnected') continue
      this.sessions.updateKernelState(sessionId, { kernelStatus: 'dead', kernelPid: null })
      this.failSessionExecutions(sessionId, reason)
      this.dispatcher.emitSynthetic({
        type: 'kernel_died',
        sessionId,
        reason,
        timestamp: Date.now()
      })
    }
  }

  private failSessionExecutions(sessionId: string, reason: string): void {
    const sess = this.sessions.getSession(sessionId)
    const active = this.activeBySession.get(sessionId)
    if (active) {
      this.activeBySession.delete(sessionId)
      sess?.store.setCellRunning(active.cellId, false)
      this.finishRun(active, { status: 'lost', outputs: sess?.store.getCell(active.cellId)?.outputs })
      active.reject(new Error(reason))
    }
    const queue = this.queuesBySession.get(sessionId)
    if (queue && queue.length > 0) {
      this.queuesBySession.set(sessionId, [])
      for (const item of queue) {
        sess?.store.setCellRunning(item.cellId, false)
        item.reject(new Error(reason))
      }
    }
    this.emit('queue_changed', sessionId)
  }

  private handleTundraEvent(event: TundraEvent): void {
    const sess = this.sessions.getSession(event.sessionId)
    if (!sess) return

    switch (event.type) {
      case 'kernel_status_changed':
        this.sessions.updateKernelState(event.sessionId, {
          kernelStatus: event.status,
          ...(event.pid !== undefined ? { kernelPid: event.pid } : {})
        })
        sess.store.updateTundraMetadata({
          kernel: {
            ...sess.store.getDocument().metadata.tundra?.kernel,
            lastStatus: event.status
          }
        })
        break

      case 'kernel_died':
        this.sessions.updateKernelState(event.sessionId, {
          kernelStatus: 'dead',
          kernelPid: null
        })
        this.failSessionExecutions(event.sessionId, event.reason)
        break

      case 'execution_input':
        sess.store.setCellExecutionCount(event.cellId, event.executionCount)
        break

      case 'kernel_state':
        this.emit('names_seen', { sessionId: event.sessionId, cellId: event.cellId, runId: event.executionId, written: event.written, deleted: event.deleted } satisfies NamesSeen)
        break

      case 'kernel_watch':
        this.emit('watch', event.sessionId, event.watching)
        break

      case 'execution_stream':
        sess.store.appendCellOutput(event.cellId, {
          output_type: 'stream',
          name: event.name,
          text: event.text
        })
        break

      case 'execution_output':
        sess.store.appendCellOutput(event.cellId, event.output)
        break

      case 'execution_display_data':
        sess.store.appendCellOutput(event.cellId, event.output, event.displayId)
        break

      case 'execution_update_display_data': {
        const changed = sess.store.updateDisplayData(event.displayId, event.data, event.metadata)
        // Another cell's output, changed through its display handle: that output is now partly this cell's
        // A run no cell can be named for (a thread of a superseded run) changed it too
        for (const target of changed) {
          if (target !== event.cellId) this.emit('output_changed', { sessionId: event.sessionId, cellId: target, by: event.cellId ?? '' })
        }
        break
      }

      case 'execution_clear_output':
        sess.store.clearCellOutputs(event.cellId, event.wait)
        break

      case 'execution_error':
        sess.store.appendCellOutput(event.cellId, {
          output_type: 'error',
          ename: event.ename,
          evalue: event.evalue,
          traceback: event.traceback
        })
        break

      case 'execution_completed': {
        // Completions from before a restart or a kernel switch no longer describe anything
        const active = this.activeBySession.get(event.sessionId)
        if (!active || active.executionId !== event.executionId) break
        const now = new Date().toISOString()
        sess.store.setCellRunning(event.cellId, false)
        sess.store.updateCellTundraMetadata(event.cellId, {
          lastRunAt: now,
          durationMs: event.durationMs,
          memory: event.memory,
          ...(active.code !== undefined
            ? { run: { codeHash: hashText(active.code), ranAt: now } }
            : {})
        })
        sess.store.updateTundraMetadata({
          kernel: {
            ...sess.store.getDocument().metadata.tundra?.kernel,
            lastRunAt: now,
            lastExecutionDurationMs: event.durationMs
          }
        })

        this.activeBySession.delete(event.sessionId)
        const cell = sess.store.getCell(event.cellId)
        this.finishRun(active, {
          status: event.status,
          durationMs: event.durationMs,
          outputs: cell?.outputs
        })
        if (event.status !== 'ok') this.skipBatch(event.sessionId, active.batchId)
        if (event.status === 'abort') active.reject(new Error('Execution aborted'))
        else active.resolve(cell?.outputs ?? [])
        void this.drainNext(event.sessionId)
        break
      }

      default:
        break
    }
  }

  async startKernel(
    sessionId: string,
    pythonPath: string,
    cwd?: string,
    gpuMode: 'auto' | 'cpu' = 'auto',
    kernelspecName?: string
  ): Promise<void> {
    this.choose(sessionId)
    // The old kernel's replies will never come, so nothing may keep waiting on them
    this.failSessionExecutions(sessionId, 'Kernel restarted')
    return this.exclusive(sessionId, () =>
      this.launchKernel(sessionId, pythonPath, cwd, gpuMode, kernelspecName)
    )
  }

  private choose(sessionId: string): number {
    const next = (this.choices.get(sessionId) ?? 0) + 1
    this.choices.set(sessionId, next)
    return next
  }

  /** Run this notebook on another machine's Jupyter server. */
  async startRemote(sessionId: string, server: RemoteServer): Promise<void> {
    const mine = this.choose(sessionId)
    // A wrong address must not cost the kernel that runs now
    await this.bridge.request('check_server', { remote: server }, sessionId)
    if (this.choices.get(sessionId) !== mine) throw new Error('Another kernel was chosen meanwhile.')
    this.failSessionExecutions(sessionId, 'Kernel restarted')
    return this.exclusive(sessionId, () => this.launchRemote(sessionId, server))
  }

  private async launchRemote(sessionId: string, server: RemoteServer): Promise<void> {
    const open = (): boolean => this.sessions.getSession(sessionId) !== undefined
    if (!open()) throw new Error('The notebook was closed')
    this.servers.set(sessionId, server)
    this.sessions.updateKernelState(sessionId, { remote: server.label, joined: Boolean(server.join), kernelPid: null, kernelStatus: 'starting', kernelLifeId: randomUUID() })
    try {
      await this.bridge.request('start_kernel', { remote: server }, sessionId, REMOTE_START_MS)
    } catch (err) {
      if (!open()) this.servers.delete(sessionId)
      this.sessions.updateKernelState(sessionId, { kernelStatus: 'dead' })
      throw err
    }
    if (!open()) {
      this.servers.delete(sessionId)
      await this.bridge.request('stop_kernel', {}, sessionId)
      throw new Error('The notebook was closed')
    }
  }

  /** One kernel start or restart at a time per session; runs wait for it. */
  private async exclusive(sessionId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.startsBySession.get(sessionId)
    const current = (async () => {
      await previous?.catch(() => {})
      await task()
    })()
    this.startsBySession.set(sessionId, current)
    try {
      await current
    } finally {
      if (this.startsBySession.get(sessionId) === current) this.startsBySession.delete(sessionId)
    }
  }

  private async launchKernel(
    sessionId: string,
    pythonPath: string,
    cwd?: string,
    gpuMode: 'auto' | 'cpu' = 'auto',
    kernelspecName?: string
  ): Promise<void> {
    const sess = this.sessions.getSession(sessionId)
    if (!sess) throw new Error(`Session '${sessionId}' not found`)

    if (!kernelspecName) {
      await this.uvManager.ensureIpykernel(pythonPath)
    }
    const assertOpen = (): void => {
      if (!this.sessions.getSession(sessionId)) throw new Error('The notebook was closed')
    }
    assertOpen()

    const env: Record<string, string> = {}
    if (gpuMode === 'cpu') {
      env.CUDA_VISIBLE_DEVICES = ''
      env.HIP_VISIBLE_DEVICES = ''
    }

    const version = await this.uvManager.getPythonVersion(pythonPath).catch(() => undefined)
    assertOpen()
    const currentTundra = sess.store.getDocument().metadata.tundra
    sess.store.updateTundraMetadata({
      environment: {
        packages: currentTundra?.environment.packages ?? [],
        ...currentTundra?.environment,
        pythonPath,
        pythonVersion: version,
        gpuMode
      },
      kernel: {
        ...currentTundra?.kernel,
        kernelspecName: kernelspecName ?? 'python3'
      }
    })

    this.servers.delete(sessionId)
    this.sessions.updateKernelState(sessionId, {
      pythonPath,
      remote: null,
      joined: false,
      kernelspecName: kernelspecName ?? null,
      kernelStatus: 'starting',
      kernelLifeId: randomUUID()
    })

    const doc = sess.store.getDocument()
    const resolvedCwd = cwd || (doc.filePath ? dirname(doc.filePath) : process.cwd())

    try {
      const res = await this.bridge.request<{ pid: number | null }>(
        'start_kernel',
        {
          pythonPath: kernelspecName ? undefined : pythonPath,
          kernelspecName,
          cwd: resolvedCwd,
          env
        },
        sessionId
      )
      if (!this.sessions.getSession(sessionId)) {
        await this.bridge.request('stop_kernel', {}, sessionId)
        assertOpen()
      }
      this.sessions.updateKernelState(sessionId, { kernelPid: res?.pid ?? null })
    } catch (err) {
      this.sessions.updateKernelState(sessionId, { kernelStatus: 'dead', kernelPid: null })
      throw err
    }
  }

  /** Queue cells in order. If one fails, the ones after it are skipped. */
  async enqueueCells(sessionId: string, cellIds: string[], author = 'user'): Promise<void> {
    const batchId = randomUUID()
    await Promise.allSettled(
      cellIds.map((cellId) => this.enqueueCell(sessionId, cellId, author, batchId))
    )
  }

  /** Skip the rest of a batch from outside: a cell it joined, started by another, failed. */
  skipRest(sessionId: string, batchId: string): void {
    this.skipBatch(sessionId, batchId)
  }

  /** Nothing waiting runs: an agent stopping the work stops all of it. */
  dropQueue(sessionId: string, why = 'Stopped before it ran: the run was interrupted'): number {
    const queue = this.queuesBySession.get(sessionId) ?? []
    this.queuesBySession.set(sessionId, [])
    for (const item of queue) item.reject(new Error(why))
    if (queue.length) this.emit('queue_changed', sessionId)
    return queue.length
  }

  private skipBatch(sessionId: string, batchId: string | undefined): void {
    const queue = this.queuesBySession.get(sessionId)
    if (!batchId || !queue) return
    this.queuesBySession.set(sessionId, queue.filter((item) => item.batchId !== batchId))
    for (const item of queue) {
      if (item.batchId === batchId) item.reject(new Error('Skipped because an earlier cell failed'))
    }
    this.emit('queue_changed', sessionId)
  }

  async enqueueCell(
    sessionId: string,
    cellId: string,
    author = 'user',
    batchId?: string
  ): Promise<CellOutput[]> {
    const sess = this.sessions.getSession(sessionId)
    if (!sess) throw new Error(`Session '${sessionId}' not found`)

    const cell = sess.store.getCell(cellId)
    if (!cell) throw new Error(`Cell '${cellId}' not found in session '${sessionId}'`)
    if (cell.cell_type !== 'code') return NOTHING_RAN

    return new Promise<CellOutput[]>((resolve, reject) => {
      const item: QueuedExecution = {
        executionId: randomUUID(),
        sessionId,
        cellId,
        author,
        batchId,
        resolve,
        reject
      }

      const queue = this.queuesBySession.get(sessionId) ?? []
      queue.push(item)
      this.queuesBySession.set(sessionId, queue)

      this.emit('queue_changed', sessionId)
      if (!this.activeBySession.has(sessionId)) {
        void this.drainNext(sessionId)
      }
    })
  }

  private async drainNext(sessionId: string): Promise<void> {
    if (this.activeBySession.has(sessionId)) return
    const queue = this.queuesBySession.get(sessionId)
    if (!queue || queue.length === 0) return

    const next = queue.shift()!
    this.activeBySession.set(sessionId, next)

    const sess = this.sessions.getSession(sessionId)
    if (!sess) {
      this.activeBySession.delete(sessionId)
      next.reject(new Error(`Session '${sessionId}' no longer exists`))
      return
    }

    const cancelled = (): boolean => this.activeBySession.get(sessionId) !== next

    try {
      await this.startsBySession.get(sessionId)?.catch(() => {})
      if (cancelled()) return

      if (sess.kernelStatus === 'disconnected' || sess.kernelStatus === 'dead') {
        const server = this.servers.get(sessionId)
        const tundraEnv = sess.store.getDocument().metadata.tundra?.environment
        const targetPy =
          sess.pythonPath ||
          (tundraEnv?.pythonPath && existsSync(tundraEnv.pythonPath) && tundraEnv.pythonPath) ||
          this.uvManager.getDefaultKernelPythonPath()
        // What was meant for another machine must not quietly run on this one
        await this.exclusive(sessionId, () =>
          server ? this.launchRemote(sessionId, server) : this.launchKernel(
            sessionId,
            targetPy,
            undefined,
            tundraEnv?.gpuMode ?? 'auto',
            sess.kernelspecName ?? undefined
          )
        )
        if (cancelled()) return
      }

      const cell = sess.store.getCell(next.cellId)
      if (!cell) {
        this.activeBySession.delete(sessionId)
        next.reject(new Error(`Cell '${next.cellId}' was deleted before execution`))
        void this.drainNext(sessionId)
        return
      }
      if (cell.cell_type !== 'code' || !cell.source.trim()) {
        // Running an emptied cell clears what its old code showed, as Jupyter does, and a thread
        // its earlier run left behind no longer prints into it
        if (cell.cell_type === 'code' && cell.outputs.length) sess.store.clearCellOutputs(next.cellId)
        void this.bridge.request('forget_cell', { cellId: next.cellId }, sessionId).catch(() => {})
        this.activeBySession.delete(sessionId)
        next.resolve(NOTHING_RAN)
        this.emit('queue_changed', sessionId)
        void this.drainNext(sessionId)
        return
      }

      sess.store.clearCellOutputs(next.cellId)
      sess.store.setCellRunning(next.cellId, true)

      next.code = cell.source
      this.emit('run_started', {
        runId: next.executionId,
        sessionId,
        cellId: next.cellId,
        kernelLifeId: sess.kernelLifeId ?? 'unknown',
        code: next.code,
        author: next.author
      } satisfies RunStarted)

      await this.bridge.request(
        'execute',
        {
          cellId: next.cellId,
          executionId: next.executionId,
          code: next.code
        },
        sessionId
      )
    } catch (err) {
      if (cancelled()) return
      this.activeBySession.delete(sessionId)
      sess.store.setCellRunning(next.cellId, false)
      this.finishRun(next, { status: 'lost' })
      this.skipBatch(sessionId, next.batchId)
      next.reject(err instanceof Error ? err : new Error(String(err)))
      void this.drainNext(sessionId)
    }
  }

  async interruptKernel(sessionId: string): Promise<void> {
    if (!this.bridge.isRunning()) return
    await this.bridge.request('interrupt_kernel', {}, sessionId)
  }

  async restartKernel(sessionId: string): Promise<void> {
    this.failSessionExecutions(sessionId, 'Kernel restarted')
    if (!this.bridge.isRunning()) return
    return this.exclusive(sessionId, async () => {
      this.sessions.updateKernelState(sessionId, { kernelLifeId: randomUUID() })
      try {
        await this.bridge.request('restart_kernel', {}, sessionId, this.servers.has(sessionId) ? REMOTE_START_MS : undefined)
      } catch (err) {
        this.sessions.updateKernelState(sessionId, { kernelStatus: 'dead', kernelPid: null })
        throw err
      }
    })
  }

  async stopKernel(sessionId: string): Promise<void> {
    this.failSessionExecutions(sessionId, 'Kernel stopped')
    if (!this.bridge.isRunning()) return
    await this.exclusive(sessionId, async () => {
      await this.bridge.request('stop_kernel', {}, sessionId)
    })
  }

  async forceKillKernel(sessionId: string): Promise<void> {
    const sess = this.sessions.getSession(sessionId)
    if (sess?.kernelPid) {
      try {
        process.kill(sess.kernelPid, 'SIGKILL')
      } catch {
        // already dead
      }
    }
    this.failSessionExecutions(sessionId, 'Kernel force-killed')
    this.sessions.updateKernelState(sessionId, { kernelStatus: 'dead', kernelPid: null })
    // Otherwise the bridge reports this death later, against whatever runs next
    if (!this.bridge.isRunning()) return
    await this.exclusive(sessionId, async () => {
      await this.bridge.request('stop_kernel', { quiet: true }, sessionId).catch(() => {})
    })
  }

  async complete(sessionId: string, code: string, cursorPos: number): Promise<CompletionResult> {
    if (!this.bridge.isRunning()) {
      return { matches: [], cursorStart: cursorPos, cursorEnd: cursorPos }
    }
    return this.bridge.request<CompletionResult>(
      'complete',
      { code, cursorPos },
      sessionId,
      5000
    )
  }

  async inspectVariables(sessionId: string): Promise<KernelVariableInfo[]> {
    if (!this.bridge.isRunning()) return []
    const res = await this.bridge.request<{ variables: KernelVariableInfo[] }>(
      'inspect_variables',
      {},
      sessionId,
      6000
    )
    return res.variables ?? []
  }

  /** More about some values. Read between cells, only when asked for. */
  /** The Python kernels that already run on a server. */
  async serverKernels(server: RemoteServer): Promise<ServerKernel[]> {
    return (await this.bridge.request<{ kernels: ServerKernel[] }>('server_kernels', { remote: server }, undefined, 65_000)).kernels
  }

  private away(sessionId: string): void {
    if (!this.servers.has(sessionId)) throw new Error('This notebook runs on this machine.')
    const status = this.sessions.getSession(sessionId)?.kernelStatus
    // While it starts, the bridge is still waiting for its first answer, and would take this one
    if (status === 'starting' || status === 'restarting') throw new Error('The kernel is still starting. Ask again in a moment.')
    if (status === 'dead' || status === 'disconnected') throw new Error('The kernel is not running.')
  }

  /** What the kernel's own Python has installed, asked between cells. */
  async remotePackages(sessionId: string, modules: string[]): Promise<PackageMap> {
    this.away(sessionId)
    return this.bridge.request<PackageMap>('package_map', { modules }, sessionId, 65_000)
  }

  async remotePip(sessionId: string, action: 'install' | 'uninstall', names: string[]): Promise<{ ok: boolean; output: string }> {
    this.away(sessionId)
    return this.bridge.request('pip', { action, names }, sessionId, 970_000)
  }

  async remoteFiles(sessionId: string, path: string): Promise<RemoteFolder> {
    this.away(sessionId)
    return this.bridge.request<RemoteFolder>('list_files', { path }, sessionId, 25_000)
  }

  async variableDetails(sessionId: string, names: string[]): Promise<VariableDetail[]> {
    return (await this.bridge.request<{ details: VariableDetail[] }>('variable_details', { names }, sessionId, 25_000)).details
  }

  async kernelMemory(sessionId: string): Promise<KernelMemory> {
    return this.bridge.request<KernelMemory>('kernel_memory', {}, sessionId, 8000)
  }

  async freeMemory(sessionId: string): Promise<{ before: KernelMemory; after: KernelMemory }> {
    return this.bridge.request('free_memory', {}, sessionId, 25_000)
  }

  async listKernelspecs(): Promise<KernelspecInfo[]> {
    const res = await this.bridge.request<{ kernelspecs: KernelspecInfo[] }>(
      'list_kernelspecs',
      {},
      undefined,
      6000
    )
    return res.kernelspecs ?? []
  }

  async sendInputReply(sessionId: string, value: string): Promise<void> {
    if (!this.bridge.isRunning()) return
    await this.bridge.request('input_reply', { value }, sessionId, 3000)
  }

  async shutdownAll(): Promise<void> {
    for (const sessionId of this.sessions.listSessionIds()) {
      this.failSessionExecutions(sessionId, 'Application shutting down')
    }
    await this.bridge.shutdown()
  }
}
