import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import { join } from 'path'
import { sourceKey, type CellDisciplineState, type DisciplineSnapshot } from '@shared/discipline'
import { CodeAnalyzer } from '../src/main/services/code-analyzer'
import { DisciplineService } from '../src/main/services/discipline-service'
import { EventDispatcher } from '../src/main/services/event-dispatcher'
import { ExecutionCoordinator } from '../src/main/services/execution-coordinator'
import { PersistenceService } from '../src/main/services/persistence-service'
import { RunLedger } from '../src/main/services/run-ledger'
import { SessionManager } from '../src/main/services/session-manager'

type Exec = { cellId: string; executionId: string; code: string }
class FakeBridge extends EventEmitter {
  execs: Exec[] = []
  starts: Array<() => void> = []
  holdStart = false
  failStart = false
  isRunning = (): boolean => true
  async request(method: string, params: never): Promise<unknown> {
    if (method === 'execute') this.execs.push(params)
    if (method === 'start_kernel') {
      if (this.failStart) throw new Error('no kernel')
      if (this.holdStart) await new Promise<void>((r) => this.starts.push(r))
      return { pid: 1 }
    }
    return {}
  }
}
const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

function setup() {
  const persistence = new PersistenceService(':memory:')
  const dispatcher = new EventDispatcher()
  const sessions = new SessionManager({ autosaveDelayMs: 0 })
  const bridge = new FakeBridge()
  const uv = {
    ensureIpykernel: async () => true,
    getPythonVersion: async () => '3',
    getDefaultKernelPythonPath: () => 'python3'
  }
  const coordinator = new ExecutionCoordinator(sessions, bridge as never, dispatcher, uv as never)
  const analyzer = new CodeAnalyzer({ scriptPath: join(process.cwd(), 'resources/python/analyzer.py'), timeoutMs: 5000 })
  const ledger = new RunLedger(persistence.getDatabase())
  const service = new DisciplineService({ sessions, coordinator, analyzer, ledger, debounceMs: 5 })
  const sess = sessions.getActiveSession()
  const sid = sess.sessionId
  const cell = sess.store.insertCell(0, 'code', 'x = 1')
  cleanup.push(() => { service.dispose(); analyzer.dispose(); sessions.disposeAll(); persistence.close() })

  const send = (event: string, data: Record<string, unknown>): void => {
    dispatcher.dispatchBridgeEvent({ protocolVersion: '1.0', kind: 'event', sessionId: sid, event, data })
  }
  const complete = (e: Exec, status = 'ok'): void =>
    send('execution_completed', { cellId: e.cellId, executionId: e.executionId, status, durationMs: 3 })
  const execCount = (n: number) => vi.waitFor(() => expect(bridge.execs).toHaveLength(n))
  const start = async (id = cell.id, author?: string): Promise<Exec> => {
    const n = bridge.execs.length
    void coordinator.enqueueCell(sid, id, author).catch(() => {})
    await execCount(n + 1)
    return bridge.execs[n]
  }
  const run = async (id = cell.id, status = 'ok', author?: string): Promise<void> => complete(await start(id, author), status)
  const state = (id = cell.id): CellDisciplineState | undefined => service.getSnapshot(sid)?.states[id]
  const expectState = (s: string, id = cell.id) =>
    vi.waitFor(() => {
      expect(state(id)?.state).toBe(s)
      expect(state(id)?.sourceKey).toBe(sourceKey(sess.store.getCell(id)!.source))
    }, 3000)
  const edit = (source: string): unknown => sess.store.updateCellSource(cell.id, source)
  const history = () => ledger.listCellRuns(sess.store.getDocument().id, cell.id)
  return { sessions, coordinator, bridge, service, sess, sid, cell, send, complete, start, run, state, expectState, edit, history, execCount, persistence }
}

describe('cell states', () => {
  it('not run → running → fresh → stale → fresh again on undo', async () => {
    const t = setup()
    await t.expectState('not_run')
    const e = await t.start()
    await t.expectState('running')
    t.complete(e)
    await t.expectState('fresh')
    t.edit('x = 2')
    await t.expectState('stale')
    expect(t.state()!.marks).toMatchObject([{ kind: 'changed', line: 1, ranSource: 'x = 1' }])
    t.edit('x = 1')
    await t.expectState('fresh')
    expect(t.state()!.marks).toEqual([])
  })

  it('harmless edits stay fresh', async () => {
    const t = setup()
    await t.run()
    t.edit('x = 1  # why')
    await t.expectState('fresh')
  })

  it('half-typed code is stale, never fresh', async () => {
    const t = setup()
    await t.run()
    t.edit('x = (1')
    await t.expectState('stale')
  })

  it('editing during a run keeps the sent code in history and ends stale', async () => {
    const t = setup()
    const e = await t.start()
    t.edit('x = 99')
    await t.expectState('running')
    expect(t.state()!.marks).toHaveLength(1)
    t.complete(e)
    await t.expectState('stale')
    expect(t.history()[0]).toMatchObject({ code: 'x = 1', status: 'ok' })
  })

  it('error and queued states', async () => {
    const t = setup()
    await t.run(t.cell.id, 'error')
    await t.expectState('error')
    const b = t.sess.store.insertCell(1, 'code', 'b')
    const e = await t.start()
    void t.coordinator.enqueueCell(t.sid, b.id).catch(() => {})
    await t.expectState('queued', b.id)
    expect(t.state(b.id)!.queuePosition).toBe(1)
    t.complete(e)
    await t.expectState('running', b.id)
  })

  it('restart and death return everything to not run', async () => {
    const t = setup()
    await t.run()
    await t.expectState('fresh')
    await t.coordinator.restartKernel(t.sid)
    await t.expectState('not_run')
    await t.run()
    await t.expectState('fresh')
    t.send('kernel_died', { reason: 'oom' })
    await t.expectState('not_run')
    expect(new Set(t.history().map((r) => r.kernelLifeId)).size).toBe(2)
  })

  it('saved output knows whether the code still matches it', async () => {
    const t = setup()
    const e = await t.start()
    t.send('execution_stream', { cellId: t.cell.id, name: 'stdout', text: 'hi' })
    t.complete(e)
    await t.coordinator.restartKernel(t.sid)
    await vi.waitFor(() => expect(t.state()).toMatchObject({ state: 'not_run', savedCodeMatches: true }))
    t.edit('y')
    await vi.waitFor(() => expect(t.state()).toMatchObject({ state: 'not_run', savedCodeMatches: false }))
  })

  it('markdown and deleted cells have no state', async () => {
    const t = setup()
    await t.expectState('not_run')
    t.sess.store.updateCellType(t.cell.id, 'markdown')
    await vi.waitFor(() => expect(t.state()).toBeUndefined())
  })

  it('streamed output does not trigger recomputation', async () => {
    const t = setup()
    await t.start()
    await t.expectState('running')
    await new Promise((r) => setTimeout(r, 40))
    let updates = 0
    t.service.on('updated', (_: DisciplineSnapshot) => updates++)
    for (let i = 0; i < 2000; i++) t.send('execution_stream', { cellId: t.cell.id, name: 'stdout', text: 'x' })
    await new Promise((r) => setTimeout(r, 60))
    // One refresh is allowed: output went from empty to present
    expect(updates).toBeLessThanOrEqual(1)
  })
})

describe('run history', () => {
  it('records author, outputs and semantic hash', async () => {
    const t = setup()
    const e = await t.start(t.cell.id, 'mcp:claude')
    t.send('execution_stream', { cellId: t.cell.id, name: 'stdout', text: 'hi' })
    t.complete(e)
    await vi.waitFor(() =>
      expect(t.history()[0]).toMatchObject({ author: 'mcp:claude', status: 'ok', durationMs: 3, semanticHash: expect.any(String), outputHash: expect.any(String) })
    )
  })

  it('a run cut off by a restart is lost, and a late completion cannot change that', async () => {
    const t = setup()
    const e = await t.start()
    await t.coordinator.restartKernel(t.sid)
    t.complete(e)
    expect(t.history()[0].status).toBe('lost')
  })

  it('cells still run when history cannot be written, and the UI is told', async () => {
    const t = setup()
    t.persistence.close()
    await t.run()
    await t.expectState('fresh')
    expect(t.service.getSnapshot(t.sid)!.historyAvailable).toBe(false)
  })
})

describe('queue recovery', () => {
  it('switching kernels during a run frees the queue', async () => {
    const t = setup()
    const p = t.coordinator.enqueueCell(t.sid, t.cell.id)
    const failed = expect(p).rejects.toThrow(/restart/i)
    await t.execCount(1)
    await t.coordinator.startKernel(t.sid, 'python3')
    await failed
    await t.run()
    await t.expectState('fresh')
  })

  it('a cell run while the kernel is starting waits for it', async () => {
    const t = setup()
    t.bridge.holdStart = true
    const starting = t.coordinator.startKernel(t.sid, 'python3')
    await vi.waitFor(() => expect(t.bridge.starts).toHaveLength(1))
    void t.coordinator.enqueueCell(t.sid, t.cell.id)
    await new Promise((r) => setTimeout(r, 20))
    expect(t.bridge.execs).toHaveLength(0)
    t.bridge.starts[0]()
    await starting
    await t.execCount(1)
    expect(t.bridge.starts).toHaveLength(1)
  })

  it('a cancelled cell never runs after the wait', async () => {
    const t = setup()
    t.bridge.holdStart = true
    const starting = t.coordinator.startKernel(t.sid, 'python3')
    await vi.waitFor(() => expect(t.bridge.starts).toHaveLength(1))
    const p = t.coordinator.enqueueCell(t.sid, t.cell.id)
    const failed = expect(p).rejects.toThrow(/stopped/)
    const stopping = t.coordinator.stopKernel(t.sid)
    t.bridge.starts[0]()
    await Promise.all([starting, stopping])
    await failed
    await new Promise((r) => setTimeout(r, 20))
    expect(t.bridge.execs).toHaveLength(0)
  })

  it('a failed start reports dead and rejects the cell', async () => {
    const t = setup()
    t.bridge.failStart = true
    await expect(t.coordinator.enqueueCell(t.sid, t.cell.id)).rejects.toThrow('no kernel')
    expect(t.sess.kernelStatus).toBe('dead')
    t.bridge.failStart = false
    await t.run()
    await t.expectState('fresh')
  })
})

describe('run several cells', () => {
  it('runs in order and skips the rest after an error, leaving other queued cells alone', async () => {
    const t = setup()
    const b = t.sess.store.insertCell(1, 'code', 'b')
    const c = t.sess.store.insertCell(2, 'code', 'c')
    const all = t.coordinator.enqueueCells(t.sid, [t.cell.id, b.id])
    const solo = t.coordinator.enqueueCell(t.sid, c.id)
    await t.execCount(1)
    t.complete(t.bridge.execs[0], 'error')
    await all
    await t.execCount(2)
    expect(t.bridge.execs[1].cellId).toBe(c.id)
    t.complete(t.bridge.execs[1])
    await solo
    expect(t.bridge.execs).toHaveLength(2)
  })
})

describe('what the kernel holds', () => {
  it('follows the kernel’s own reports, run by run, and starts over with the kernel', async () => {
    const t = setup()
    const e = await t.start()
    // As in the app: the kernel says it watches once it has started
    t.send('kernel_watch', { watching: true })
    // A report about another run is not about this one
    t.send('kernel_state', { cellId: t.cell.id, executionId: 'someone-else', written: ['nope'], deleted: [] })
    t.send('kernel_state', { cellId: t.cell.id, executionId: e.executionId, written: ['x'], deleted: [] })
    t.complete(e)
    await vi.waitFor(() => expect(t.service.getSnapshot(t.sid)?.kernel).toMatchObject({ watching: true, held: { x: { cell: t.cell.id } }, ghosts: [] }))
    expect(t.service.getSnapshot(t.sid)!.kernel!.held.nope).toBeUndefined()
    // Edited so it no longer makes x: the kernel's x is a ghost of the old code
    t.edit('y = 2')
    await vi.waitFor(() => expect(t.service.getSnapshot(t.sid)!.kernel!.notes[t.cell.id]).toEqual([{ kind: 'ghost', name: 'x', why: 'edited', level: 'warning' }]), 3000)
    await t.coordinator.restartKernel(t.sid)
    await vi.waitFor(() => expect(t.service.getSnapshot(t.sid)!.kernel).toMatchObject({ watching: null, held: {} }))
  })
})

describe('what the kernel holds, review 9', () => {
  const kernel = (t: ReturnType<typeof setup>) => t.service.getSnapshot(t.sid)!.kernel!
  const report = (t: ReturnType<typeof setup>, e: Exec, written: string[], deleted: string[] = []) =>
    t.send('kernel_state', { cellId: e.cellId, executionId: e.executionId, written, deleted })

  it('a cell emptied after it ran: its output is stale, and what it made is a ghost', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    const e = await t.start()
    report(t, e, ['x'])
    t.complete(e)
    await t.expectState('fresh')
    t.sess.store.appendCellOutput(t.cell.id, { output_type: 'stream', name: 'stdout', text: '1\n' })
    t.edit('')
    await vi.waitFor(() => {
      expect(t.state()?.state).toBe('stale')
      expect(kernel(t).ghosts).toEqual([{ name: 'x', from: t.cell.id, why: 'edited' }])
    }, 3000)
    // Running it now clears that output, and then nothing is shown that is not true
    await t.coordinator.enqueueCell(t.sid, t.cell.id)
    expect(t.sess.store.getCell(t.cell.id)!.outputs).toEqual([])
    await t.expectState('not_run')
  })

  it('an empty cell above does not hide a name nothing makes', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    t.edit('')
    const below = t.sess.store.insertCell(1, 'code', 'print(nope)')
    await vi.waitFor(() => expect(kernel(t).notes[below.id]).toEqual([{ kind: 'undefined', name: 'nope', why: 'nowhere', level: 'error' }]), 3000)
  })

  it('x = x + 1 run again started from its own result', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    const e1 = await t.start()
    report(t, e1, ['x'])
    t.complete(e1)
    const inc = t.sess.store.insertCell(1, 'code', 'x = x + 1')
    for (let i = 0; i < 2; i++) {
      const e = await t.start(inc.id)
      report(t, e, ['x'])
      t.complete(e)
      await t.expectState('fresh', inc.id)
    }
    await vi.waitFor(() => expect(kernel(t).notes[inc.id]).toEqual([{ kind: 'old_value', name: 'x', from: inc.id, why: 'rerun', level: 'warning' }]), 3000)
  })

  it('x = 1 again binds x, though the kernel sees the same object', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    const e1 = await t.start()
    report(t, e1, ['x'])
    t.complete(e1)
    const again = t.sess.store.insertCell(1, 'code', 'x = 1')
    const e2 = await t.start(again.id)
    report(t, e2, [])
    t.complete(e2)
    await vi.waitFor(() => expect(kernel(t).held.x?.cell).toBe(again.id), 3000)
    t.sess.store.deleteCell(t.cell.id)
    await vi.waitFor(() => expect(kernel(t).ghosts).toEqual([]), 3000)
  })

  it('a cell turned into text no longer makes what it made', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    const e1 = await t.start()
    report(t, e1, ['x'])
    t.complete(e1)
    await t.expectState('fresh')
    t.sess.store.updateCellType(t.cell.id, 'markdown')
    await vi.waitFor(() => expect(kernel(t).ghosts).toEqual([{ name: 'x', from: t.cell.id, why: 'deleted' }]), 3000)
  })
})

describe('an output another cell changed, review 9', () => {
  it('cell 2 updates the display cell 1 made: fine while cell 2 is current, doubted once it is not', async () => {
    const t = setup()
    const shower = await t.start()
    t.send('execution_display_data', { cellId: t.cell.id, executionId: shower.executionId, output: { output_type: 'display_data', data: { 'text/plain': 'v1' }, metadata: {} }, displayId: 'd1' })
    t.complete(shower)
    const updater = t.sess.store.insertCell(1, 'code', 'h.update("v2")')
    const e = await t.start(updater.id)
    t.send('execution_update_display_data', { cellId: updater.id, executionId: e.executionId, displayId: 'd1', data: { 'text/plain': 'v2' }, metadata: {} })
    t.complete(e)
    await vi.waitFor(() => expect(t.state()?.outputFrom).toBe(updater.id), 3000)
    const { doubts } = await import('../src/shared/export-marks')
    const doubt = () => doubts(t.sess.store.getDocument().cells, t.service.getSnapshot(t.sid)).get(t.cell.id)
    expect(doubt()).toBeUndefined()
    t.sess.store.updateCellSource(updater.id, 'h.update("v3")')
    await vi.waitFor(() => expect(doubt()?.word).toBe('UPDATED'), 3000)
    // Its own run again makes the output its own
    await t.run()
    await vi.waitFor(() => expect(t.state()?.outputFrom).toBeUndefined(), 3000)
  })
})

describe('review 10', () => {
  const kernel = (t: ReturnType<typeof setup>) => t.service.getSnapshot(t.sid)!.kernel!
  const report = (t: ReturnType<typeof setup>, e: Exec, written: string[], deleted: string[] = []) =>
    t.send('kernel_state', { cellId: e.cellId, executionId: e.executionId, written, deleted })

  it('UPDATED stays when the updating cell is changed and run again without updating', async () => {
    const t = setup()
    const shower = await t.start()
    t.send('execution_display_data', { cellId: t.cell.id, executionId: shower.executionId, output: { output_type: 'display_data', data: { 'text/plain': 'v1' }, metadata: {} }, displayId: 'd1' })
    t.complete(shower)
    const updater = t.sess.store.insertCell(1, 'code', 'h.update("v2")')
    const e = await t.start(updater.id)
    t.send('execution_update_display_data', { cellId: updater.id, executionId: e.executionId, displayId: 'd1', data: { 'text/plain': 'v2' }, metadata: {} })
    t.complete(e)
    await vi.waitFor(() => expect(t.state()?.outputFrom).toBe(updater.id), 3000)
    t.sess.store.updateCellSource(updater.id, 'print("done")')
    await t.run(updater.id)
    await t.expectState('fresh', updater.id)
    await vi.waitFor(() => expect(t.state()?.outputSuperseded).toBe(true), 3000)
  })

  it('df = df.dropna() run twice says nothing', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    t.edit('df = load()')
    const e1 = await t.start()
    report(t, e1, ['df'])
    t.complete(e1)
    const clean = t.sess.store.insertCell(1, 'code', 'df = df.dropna()')
    for (let i = 0; i < 2; i++) {
      const e = await t.start(clean.id)
      report(t, e, ['df'])
      t.complete(e)
      await t.expectState('fresh', clean.id)
    }
    await new Promise((r) => setTimeout(r, 300))
    expect(kernel(t).notes[clean.id]).toBeUndefined()
  })

  it('a cell emptied while it runs is still running', async () => {
    const t = setup()
    await t.start()
    t.edit('')
    await vi.waitFor(() => expect(t.state()?.state).toBe('running'), 3000)
  })

  it('Run All twice: x = 1 keeps the same object, and the next cell does not start from its own result', async () => {
    const t = setup()
    t.send('kernel_watch', { watching: true })
    const inc = t.sess.store.insertCell(1, 'code', 'x = max(x, 0) + 0 * x')
    const runAll = async (first: boolean) => {
      const a = await t.start()
      report(t, a, first ? ['x'] : [])
      t.complete(a)
      const b = await t.start(inc.id)
      report(t, b, first ? ['x'] : [])
      t.complete(b)
      await t.expectState('fresh', inc.id)
    }
    await runAll(true)
    await new Promise((r) => setTimeout(r, 300))
    await runAll(false)
    await new Promise((r) => setTimeout(r, 300))
    expect(kernel(t).notes[inc.id]).toBeUndefined()
  })
})
