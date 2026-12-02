import { EventEmitter } from 'events'
import {
  sourceKey,
  type CellDisciplineState,
  type DisciplineSnapshot,
  type HeldName,
  type RunStatus,
  type StateMark
} from '@shared/discipline'
import type { NotebookCell } from '@shared/types'
import { CodeAnalyzer, fallbackFacts, type CodeFacts, type NameFacts } from './code-analyzer'
import { ExecutionCoordinator, type NamesSeen, type RunFinished, type RunStarted } from './execution-coordinator'
import { kernelView } from './kernel-tree'
import { hashText, RunLedger } from './run-ledger'
import { SessionManager, type NotebookSession } from './session-manager'
import { buildSequence, type TreeCell } from './notebook-tree'
import { diffStatements } from './statement-diff'

interface LatestRun {
  runId: string
  code: string
  status: RunStatus
  /** Order of runs within this kernel life. */
  order: number
  /** Names the kernel held from this very cell when the run began. */
  ownBefore: string[]
  /** Its certain writes are in `held`. */
  bound?: boolean
}

interface Tracked {
  /** Latest run of each cell in the current kernel life. */
  runs: Map<string, LatestRun>
  order: number
  /** How often each name was written in this kernel life, and when last. */
  wrote: Map<string, { changes: number; last: number }>
  /** What the kernel holds, by its own reports: each name and the run that made it. */
  held: Map<string, HeldName>
  /** Whether the kernel reports at all, in this kernel life. */
  watching: boolean | null
  /** Outputs another cell changed since their own cell ran: target cell to the cell that changed it. */
  /** Outputs another run changed: target cell to each cell that changed it, and that run ('' when unknown). */
  changedBy: Map<string, Map<string, string>>
  /** Names the kernel says a run deleted, and that run. */
  deleted: Map<string, HeldName>
  /** Cells whose last good run's certain writes are not in `held` yet. */
  unbound: Set<string>
  /** Work that will change the snapshot when it ends. */
  pending: Set<Promise<unknown>>
  watched: NotebookCell[]
  timer: NodeJS.Timeout | null
  version: number
  snapshot: DisciplineSnapshot | null
}

export interface DisciplineServiceOptions {
  sessions: SessionManager
  coordinator: ExecutionCoordinator
  analyzer: CodeAnalyzer
  ledger: RunLedger
  debounceMs?: number
}

/** Knows, for every cell, whether the code on screen is the code the kernel ran. */
export class DisciplineService extends EventEmitter {
  private tracked = new Map<string, Tracked>()
  private disposed = false
  private readonly sessions: SessionManager
  private readonly coordinator: ExecutionCoordinator
  private readonly analyzer: CodeAnalyzer
  private readonly ledger: RunLedger
  private readonly debounceMs: number

  constructor(options: DisciplineServiceOptions) {
    super()
    this.sessions = options.sessions
    this.coordinator = options.coordinator
    this.analyzer = options.analyzer
    this.ledger = options.ledger
    this.debounceMs = options.debounceMs ?? 120

    this.coordinator.on('run_started', (run: RunStarted) => this.onRunStarted(run))
    this.coordinator.on('run_finished', (run: RunFinished) => this.onRunFinished(run))
    this.coordinator.on('queue_changed', (sessionId: string) => this.schedule(sessionId))
    this.coordinator.on('names_seen', (seen: NamesSeen) => this.onNamesSeen(seen))
    this.coordinator.on('output_changed', ({ sessionId, cellId, by }: { sessionId: string; cellId: string; by: string }) => {
      if (!this.sessions.getSession(sessionId)) return
      const t = this.track(sessionId)
      // A run from before a restart cannot reach an output of this kernel life
      if (!t.runs.has(cellId)) return
      const updaters = t.changedBy.get(cellId) ?? t.changedBy.set(cellId, new Map()).get(cellId)!
      updaters.set(by, by ? (t.runs.get(by)?.runId ?? '') : '')
      this.schedule(sessionId)
    })
    this.coordinator.on('watch', (sessionId: string, watching: boolean) => {
      if (!this.sessions.getSession(sessionId)) return
      this.track(sessionId).watching = watching
      this.schedule(sessionId)
    })
    this.sessions.on('kernel_life_changed', (sessionId: string) => {
      this.track(sessionId).runs.clear()
      // A new map, so late answers about the old kernel land in the old one
      this.track(sessionId).wrote = new Map()
      this.track(sessionId).held = new Map()
      this.track(sessionId).watching = null
      this.track(sessionId).changedBy.clear()
      this.track(sessionId).deleted = new Map()
      this.track(sessionId).unbound = new Set()
      this.schedule(sessionId)
    })
    this.sessions.on('session_document_changed', ({ sessionId }: { sessionId: string }) => {
      if (this.cellsChanged(sessionId)) this.schedule(sessionId)
    })
    this.sessions.on('session_closed', (sessionId: string) => {
      const tracked = this.tracked.get(sessionId)
      if (tracked?.timer) clearTimeout(tracked.timer)
      this.tracked.delete(sessionId)
    })
    for (const sessionId of this.sessions.listSessionIds()) this.schedule(sessionId)
  }

  getSnapshot(sessionId: string): DisciplineSnapshot | null {
    return this.tracked.get(sessionId)?.snapshot ?? null
  }

  /** The snapshot once everything that has happened so far is in it. */
  async settled(sessionId: string): Promise<DisciplineSnapshot | null> {
    const t = this.tracked.get(sessionId)
    if (!t) return null
    // A busy notebook keeps changing, so this gives up rather than chase it
    for (let tries = 0; tries < 6 && !this.disposed; tries++) {
      await Promise.allSettled([...t.pending])
      if (t.timer) clearTimeout(t.timer)
      t.timer = null
      const version = t.version
      await this.refresh(sessionId, t)
      if (t.version === version && t.pending.size === 0) break
    }
    return t.snapshot
  }

  dispose(): void {
    this.disposed = true
    for (const t of this.tracked.values()) if (t.timer) clearTimeout(t.timer)
  }

  private track(sessionId: string): Tracked {
    let t = this.tracked.get(sessionId)
    if (!t) {
      t = { runs: new Map(), order: 0, wrote: new Map(), held: new Map(), watching: null, changedBy: new Map(), deleted: new Map(), unbound: new Set(), pending: new Set(), watched: [], timer: null, version: 0, snapshot: null }
      this.tracked.set(sessionId, t)
    }
    return t
  }

  private onRunStarted(run: RunStarted): void {
    const sess = this.sessions.getSession(run.sessionId)
    if (!sess) return
    const t = this.track(run.sessionId)
    // Its own run makes its output its own again
    t.changedBy.delete(run.cellId)
    // The last run's certain writes first: the kernel says nothing of a write that keeps the same object
    // Only runs whose writes are not in yet: a few, not every run so far
    for (const id of t.unbound) {
      const r = t.runs.get(id)
      if (!r || r.bound || r.status === 'running') t.unbound.delete(id)
      else if (id !== run.cellId) this.bindCertain(sess, t, id, r)
    }
    const ownBefore: string[] = []
    for (const [name, h] of t.held) if (h.cell === run.cellId) ownBefore.push(name)
    t.runs.set(run.cellId, {
      order: ++t.order,
      runId: run.runId,
      code: run.code,
      status: 'running',
      ownBefore
    })
    this.ledger.begin({ ...run, notebookId: sess.store.getDocument().id })
    void this.facts(sess, run.code).then((facts) => {
      if (facts && !this.disposed) this.ledger.setSemanticHash(run.runId, facts.semanticHash)
    })
    this.schedule(run.sessionId)
  }

  /** The kernel's own word on what a run wrote and deleted. */
  private onNamesSeen(seen: NamesSeen): void {
    const t = this.tracked.get(seen.sessionId)
    const run = t?.runs.get(seen.cellId)
    // Only for the run it is about, in this kernel life
    if (!t || run?.runId !== seen.runId) return
    for (const name of seen.deleted) {
      t.held.delete(name)
      t.deleted.set(name, { cell: seen.cellId, order: run.order })
    }
    for (const name of seen.written) {
      t.held.set(name, { cell: seen.cellId, order: run.order })
      t.deleted.delete(name)
    }
    this.schedule(seen.sessionId)
  }

  private onRunFinished(run: RunFinished): void {
    const tracked = this.tracked.get(run.sessionId)
    const latest = tracked?.runs.get(run.cellId)
    if (latest?.runId === run.runId) latest.status = run.status
    const sess = this.sessions.getSession(run.sessionId)
    if (tracked && sess && latest?.runId === run.runId) {
      const { order, code } = latest
      const { wrote, held } = tracked
      const ok = run.status === 'ok'
      // At once, so the next run started before the names below arrive still binds it first
      if (ok) tracked.unbound.add(run.cellId)
      const work: Promise<void> = this.names(sess, code).then((n) => {
        // The kernel may have restarted meanwhile
        if (!n || this.disposed || tracked.wrote !== wrote) return
        for (const name of new Set([...n.writes, ...n.maybeWrites, ...n.mutations])) {
          const was = wrote.get(name)
          wrote.set(name, { changes: (was?.changes ?? 0) + 1, last: Math.max(order, was?.last ?? 0) })
        }
        if (ok && tracked.held === held) this.bindCertain(sess, tracked, run.cellId, latest)
        this.schedule(run.sessionId)
      })
      tracked.pending.add(work)
      void work.finally(() => tracked.pending.delete(work)).catch(() => {})
    }
    this.ledger.finish(run.runId, run)
    this.schedule(run.sessionId)
  }

  /**
   * x = 1 when x already is 1 binds x, though the kernel sees the same object and says nothing.
   * A run that ended well reached every certain write, so the name is this cell's now. Done at once
   * when the code's names are known, so the next run (Run All) starts from the right maker.
   */
  private bindCertain(sess: NotebookSession, t: Tracked, cellId: string, run: LatestRun): void {
    if (run.status !== 'ok' || run.bound) return
    const n = this.analyzer.cachedNames(this.python(sess), run.code)
    if (!n || sess.kernelspecName !== null) return
    run.bound = true
    t.unbound.delete(cellId)
    for (const name of n.writes) {
      const h = t.held.get(name)
      if (h && h.order < run.order) t.held.set(name, { cell: cellId, order: run.order })
    }
  }

  /** Output arrives far more often than code changes, so compare only what matters. */
  private cellsChanged(sessionId: string): boolean {
    const sess = this.sessions.getSession(sessionId)
    if (!sess) return false
    const t = this.track(sessionId)
    const cells = sess.store.getDocument().cells
    const same =
      cells.length === t.watched.length &&
      cells.every((c, i) => {
        const w = t.watched[i]
        return (
          c === w ||
          (c.id === w.id &&
            c.source === w.source &&
            c.cell_type === w.cell_type &&
            c.outputs.length > 0 === w.outputs.length > 0 &&
            c.metadata.tundra?.run?.codeHash === w.metadata.tundra?.run?.codeHash)
        )
      })
    t.watched = cells
    return !same
  }

  private schedule(sessionId: string): void {
    if (this.disposed || !this.sessions.getSession(sessionId)) return
    const t = this.track(sessionId)
    t.version++
    if (t.timer) clearTimeout(t.timer)
    t.timer = setTimeout(() => {
      t.timer = null
      void this.refresh(sessionId, t)
    }, this.debounceMs)
  }

  private async refresh(sessionId: string, t: Tracked): Promise<void> {
    const sess = this.sessions.getSession(sessionId)
    if (!sess) return
    const version = t.version
    const doc = sess.store.getDocument()
    const queue = this.coordinator.getQueuedCellIds(sessionId)
    const activeCell = this.coordinator.getActiveCellId(sessionId)

    const states: Record<string, CellDisciplineState> = {}
    for (const cell of doc.cells) {
      if (cell.cell_type !== 'code') continue
      states[cell.id] = await this.describe(sess, t, cell, activeCell, queue)
      // A newer change is already scheduled; never publish facts about old code
      if (t.version !== version || this.disposed) return
    }

    const tree = await Promise.all(
      doc.cells
        .filter((c) => c.cell_type === 'code')
        .map(async (c): Promise<TreeCell> => {
          const run = t.runs.get(c.id)
          const [names, ranNames] = await Promise.all([this.names(sess, c.source), run ? this.names(sess, run.code) : null])
          // It read a name the kernel held from this cell itself: x = x + 1, run again
          // Only for accumulation (x += 1, x = x + 1): df = df.dropna() run twice gives the same
          const fedBySelf = ranNames && run ? run.ownBefore.filter((n) => ranNames.accumulates?.includes(n)) : []
          return { id: c.id, names, run: run ? { order: run.order, names: ranNames, done: run.status !== 'running', ...(fedBySelf.length ? { fedBySelf } : {}) } : null }
        })
    )
    // Cells that were deleted, or are text now, may still have left names in the kernel
    const gone = await Promise.all(
      [...t.runs]
        .filter(([id]) => !doc.cells.some((c) => c.id === id && c.cell_type === 'code'))
        .map(async ([id, run]) => ({ id, order: run.order, names: await this.names(sess, run.code) }))
    )
    if (t.version !== version || this.disposed) return

    const stateOf = Object.fromEntries(Object.entries(states).map(([id, s]) => [id, s.state]))
    t.snapshot = {
      sequence: buildSequence(tree, gone, t.wrote),
      kernel: kernelView(tree, stateOf, t.held, t.watching, t.deleted),
      sessionId,
      notebookId: doc.id,
      states,
      checksAvailable: sess.kernelspecName !== null || this.analyzer.available(this.python(sess)),
      historyAvailable: this.ledger.healthy
    }
    this.emit('updated', t.snapshot)
  }

  private async describe(
    sess: NotebookSession,
    t: Tracked,
    cell: NotebookCell,
    activeCell: string | null,
    queue: string[]
  ): Promise<CellDisciplineState> {
    const run = t.runs.get(cell.id)
    // Emptied while it runs or waits: it still runs or waits
    if (!cell.source.trim() && activeCell === cell.id) return { cellId: cell.id, state: 'running', sourceKey: sourceKey(cell.source), marks: [] }
    if (!cell.source.trim()) {
      // Emptied after it ran: what is still shown came from code that is gone
      const shows = cell.outputs.length > 0
      return {
        cellId: cell.id,
        state: shows && run && run.status !== 'running' ? 'stale' : 'not_run',
        sourceKey: sourceKey(cell.source),
        marks: [],
        ...(shows && !run ? { savedCodeMatches: false } : {})
      }
    }
    const { same, marks } = run
      ? await this.compare(sess, run.code, cell.source)
      : { same: false, marks: [] }
    const base = { cellId: cell.id, sourceKey: sourceKey(cell.source), marks, ...this.updatedBy(sess, t, cell) }

    if (activeCell === cell.id) return { ...base, state: 'running' }
    const queued = queue.indexOf(cell.id)
    if (queued >= 0) return { ...base, state: 'queued', queuePosition: queued + 1 }
    if (!run) {
      const saved = cell.metadata.tundra?.run
      return {
        ...base,
        state: 'not_run',
        ...(saved && cell.outputs.length > 0
          ? { savedCodeMatches: saved.codeHash === hashText(cell.source) }
          : {})
      }
    }
    if (run.status === 'running') return { ...base, state: 'running' }
    if (run.status !== 'ok') return { ...base, state: 'error', ...(same ? {} : { edited: true }) }
    return { ...base, state: same ? 'fresh' : 'stale' }
  }

  /** Which other run changed this output, and whether that run still stands. */
  private updatedBy(sess: NotebookSession, t: Tracked, cell: NotebookCell): Pick<CellDisciplineState, 'outputFrom' | 'outputSuperseded'> {
    const updaters = t.changedBy.get(cell.id)
    if (!updaters?.size) return {}
    // Cleared since: nothing shown was changed by them
    if (!cell.outputs.length) {
      t.changedBy.delete(cell.id)
      return {}
    }
    const code = new Set(sess.store.getDocument().cells.filter((c) => c.cell_type === 'code').map((c) => c.id))
    let first: string | undefined
    for (const [by, runId] of updaters) {
      const gone = !by || !runId || t.runs.get(by)?.runId !== runId || !code.has(by)
      if (gone) return { outputFrom: by, outputSuperseded: true }
      first ??= by
    }
    return first === undefined ? {} : { outputFrom: first }
  }

  private async compare(
    sess: NotebookSession,
    ran: string,
    current: string
  ): Promise<{ same: boolean; marks: StateMark[] }> {
    if (ran === current) return { same: true, marks: [] }
    const [a, b] = await Promise.all([this.facts(sess, ran), this.facts(sess, current)])
    if (a && b) {
      return {
        same: a.semanticHash === b.semanticHash,
        marks: diffStatements(a.statements, b.statements)
      }
    }
    return {
      same: false,
      marks: diffStatements(fallbackFacts(ran).statements, fallbackFacts(current).statements)
    }
  }

  private python(sess: NotebookSession): string {
    return sess.pythonPath ?? this.coordinator.getDefaultPythonPath()
  }

  private async names(sess: NotebookSession, source: string): Promise<NameFacts | null> {
    if (sess.kernelspecName !== null) return null
    // An empty cell makes and reads nothing; it is not a cell that cannot be read
    if (!source.trim()) return { reads: [], maybeReads: [], writes: [], maybeWrites: [], mutations: [], builtins: [], opaque: [] }
    return this.analyzer.names(this.python(sess), source)
  }

  private async facts(sess: NotebookSession, source: string): Promise<CodeFacts | null> {
    // A named kernelspec may not be Python at all
    if (sess.kernelspecName !== null) return null
    return this.analyzer.analyze(this.python(sess), source)
  }
}
