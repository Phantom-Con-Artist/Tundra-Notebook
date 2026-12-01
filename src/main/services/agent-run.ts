import type { DisciplineSnapshot } from '@shared/discipline'
import { say as sayMemory } from '@shared/memory'
import { EMPTY, oldInputs, whyOld } from '@shared/sequence'
import { dirname } from 'path'
import type { ExecutionCoordinator, RunFinished, RunStarted } from './execution-coordinator'
import { markFiles, readOutputs, writtenFiles, type FileMark, type ImageContent, type Media } from './output-reader'
import type { NotebookSession } from './session-manager'

export type RunStatusWord = 'ok' | 'error' | 'stopped' | 'still_running' | 'queued' | 'needs_input' | 'skipped' | 'not_run'

export interface RunReport {
  status: RunStatusWord
  cell: number
  cellId: string
  runCount?: number | null
  durationMs?: number
  /** What the run added, when it is worth saying. */
  memory?: string
  error?: { name: string; message: string; line: number | null; code: string | null }
  output?: string
  outputCut?: number
  files?: Array<{ path: string; kind: string; bytes: number }>
  written?: Array<{ path: string; bytes: number; change: string; preview?: string }>
  /** Why this result may not be true, if there is a reason. */
  warnings?: string[]
  /** Cells whose output no longer holds. */
  nowOutOfDate?: string[]
  next?: string
}

interface Live {
  promise: Promise<'ok' | Error>
  startedAt: number
  /** Shared by the cells of one batch, so a file is told once. */
  before: Map<string, FileMark>
  written?: Awaited<ReturnType<typeof writtenFiles>>
  done: 'ok' | Error | null
  code: string
  /** The kernel said it failed, even if no error was printed. */
  failed?: boolean
  started?: boolean
}

interface Options {
  coordinator: ExecutionCoordinator
  discipline: (sessionId: string) => DisciplineSnapshot | null
  /** The same, after everything so far is in it. */
  settled: (sessionId: string) => Promise<DisciplineSnapshot | null>
  /** The prompt of a cell that is waiting for an answer. */
  waitingFor: (sessionId: string, cellId: string) => string | null
  media: Media
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Runs cells for agents, and says everything about how it went in one answer. */
export class AgentRuns {
  private live = new Map<string, Live>()

  constructor(private readonly o: Options) {
    this.follow()
  }

  /** Start, unless it is already running or waiting: then join that run. */
  async start(sess: NotebookSession, cellIds: string | string[], author: string, batchId?: string, still: () => boolean = () => true): Promise<boolean> {
    const { filePath, id: docId } = sess.store.getDocument()
    // On another machine the files it writes are not here
    const before = await markFiles(filePath && !sess.remote ? dirname(filePath) : null)
    // Nothing waits from here on: a batch is queued whole before any of it can fail,
    // and two agents cannot both find the same cell idle
    if (!still() || sess.store.disposed || sess.store.getDocument().id !== docId) return false
    for (const id of [cellIds].flat()) this.queue(sess, id, author, before, batchId)
    return true
  }

  /** The code that really ran, which may be newer than what was queued, and whether it failed. */
  private follow(): void {
    this.o.coordinator.on?.('run_started', (e: RunStarted) => {
      const live = this.live.get(`${e.sessionId}\n${e.cellId}`)
      if (live?.done !== null) return
      live.code = e.code
      live.started = true
      // The end of a run before this one is not its own
      live.failed = false
    })
    this.o.coordinator.on?.('run_finished', (e: RunFinished) => {
      const live = this.live.get(`${e.sessionId}\n${e.cellId}`)
      if (live?.done === null && live.started) live.failed = e.status === 'error'
    })
  }

  /** A closed notebook's runs, with their pictures, are no longer needed. */
  forget(sessionId: string): void {
    for (const key of this.live.keys()) if (key.startsWith(`${sessionId}\n`)) this.live.delete(key)
  }

  private queue(sess: NotebookSession, cellId: string, author: string, before: Map<string, FileMark>, batchId?: string): void {
    const key = `${sess.sessionId}\n${cellId}`
    const going = this.live.get(key)
    if (going && going.done === null) return
    const cell = sess.store.getCell(cellId)
    const live: Live = { startedAt: Date.now(), before, done: null, code: cell?.source ?? '', promise: Promise.resolve('ok') }
    // Known before it is asked for, since it may start at once
    this.live.set(key, live)
    live.promise = this.o.coordinator
      .enqueueCell(sess.sessionId, cellId, author, batchId)
      .then(() => 'ok' as const)
      .catch((err) => (err instanceof Error ? err : new Error(String(err))))
      .then((end) => (live.done = end))
  }

  /** Wait a while, then report. Comes back early when the cell ends or asks the person something. */
  async report(sess: NotebookSession, cellId: string, waitMs: number, tick?: (elapsedMs: number) => void): Promise<{ report: RunReport; images: ImageContent[] }> {
    const live = this.live.get(`${sess.sessionId}\n${cellId}`)
    const cells = sess.store.getDocument().cells
    const number = cells.findIndex((c) => c.id === cellId) + 1
    const base = { cell: number, cellId }
    if (!live) return { report: { ...base, status: 'not_run', next: 'Nothing has run this cell through an agent. Use tundra_run_cell.' }, images: [] }

    const until = Date.now() + waitMs
    let prompt: string | null = null
    while (live.done === null && Date.now() < until && (prompt = this.o.waitingFor(sess.sessionId, cellId)) === null) {
      await Promise.race([live.promise, sleep(Math.min(1000, Math.max(1, until - Date.now())))])
      if (live.done === null) tick?.(Date.now() - live.startedAt)
    }
    if (live.done === null) prompt = this.o.waitingFor(sess.sessionId, cellId)
    const cell = sess.store.getCell(cellId)
    if (!cell) return { report: { ...base, status: 'stopped', next: 'The cell was deleted.' }, images: [] }
    const snapshot = live.done === null ? this.o.discipline(sess.sessionId) : await this.o.settled(sess.sessionId)
    const read = await readOutputs(cell.outputs, live.code, this.o.media)
    const folder = sess.remote ? null : sess.store.getDocument().filePath
    // Looked for once, at the first report after the end; asking again tells the same
    if (live.done !== null && !live.written) {
      live.written = await writtenFiles(folder ? dirname(folder) : null, live.before, this.o.media)
      live.before = new Map()
    }
    const written = live.written ?? { files: [], more: 0 }
    const images = [...read.images, ...written.files.flatMap((f) => (f.image ? [f.image] : []))].slice(0, 5)

    // What the cell says of its last run is about this one only if this one ended
    const ended = live.done === 'ok'
    const common: Omit<RunReport, 'status'> = {
      ...base,
      runCount: cell.execution_count,
      durationMs: live.done === null || !ended ? Date.now() - live.startedAt : (cell.metadata.tundra?.durationMs ?? Date.now() - live.startedAt),
      ...(ended && sayMemory(cell.metadata.tundra?.memory) ? { memory: sayMemory(cell.metadata.tundra?.memory) } : {}),
      output: read.text || (live.done === null ? '(nothing yet)' : '(no output)'),
      ...(read.cut ? { outputCut: read.cut } : {}),
      ...(read.files.length ? { files: read.files } : {}),
      ...(written.files.length ? { written: written.files.map(({ image: _image, ...f }) => f) } : {})
    }
    if (live.done === null) {
      if (prompt !== null) return { report: { ...common, status: 'needs_input', next: `The cell asks the person: ${JSON.stringify(prompt)}. Only they can answer, in the notebook. Tell them, then use tundra_wait. Or tundra_interrupt.` }, images }
      const state = this.o.discipline(sess.sessionId)?.states[cellId]
      const queued = state?.state === 'queued'
      return { report: { ...common, status: queued ? 'queued' : 'still_running', next: `${queued ? `Waiting for ${state.queuePosition ?? 'some'} in line.` : 'Still running; this is the output so far.'} Use tundra_wait to keep waiting or tundra_interrupt to stop it.` }, images }
    }
    if (live.done instanceof Error) {
      const skipped = /Skipped/.test(live.done.message)
      const status = skipped ? 'skipped' : 'stopped'
      return { report: { ...common, status, output: skipped ? undefined : common.output, warnings: [live.done.message], next: skipped ? 'Fix the cell that failed first.' : /died|stopped|exited|restart/i.test(live.done.message) ? 'The kernel has lost its variables. Run the cells this one needs, then this one.' : undefined }, images }
    }
    // Emptied before its turn, nothing ran. Emptied while it ran, it did
    if (!live.started && (cell.cell_type !== 'code' || !cell.source.trim())) return { report: { ...base, status: 'ok', output: cell.cell_type === 'code' ? '(the cell is empty)' : '(a text cell, so nothing ran)' }, images: [] }
    const consequences = this.consequences(sess, snapshot, cellId, live)
    if (read.error) {
      return { report: { ...common, ...consequences, status: 'error', error: read.error, next: `It failed${read.error.line ? ` on line ${read.error.line}` : ''}. Names it wrote before failing are in the kernel. Fix the cause and run it again.` }, images }
    }
    if (live.failed) return { report: { ...common, ...consequences, status: 'error', next: 'The kernel says it failed, but printed no error.' }, images }
    return { report: { ...common, ...consequences, status: 'ok' }, images }
  }

  private consequences(sess: NotebookSession, snapshot: DisciplineSnapshot | null, cellId: string, live: Live): Pick<RunReport, 'warnings' | 'nowOutOfDate'> {
    const cells = sess.store.getDocument().cells
    const numberOf = (id: string): string => `cell ${cells.findIndex((c) => c.id === id) + 1}`
    const sequence = snapshot?.sequence ?? EMPTY
    const warnings: string[] = []
    if (sess.store.getCell(cellId)?.source !== live.code) warnings.push('The code changed while it ran, so this output belongs to the earlier code.')
    const old = oldInputs(sequence, sequence.order ?? [], snapshot?.states ?? {})
    const mine = old.get(cellId)
    if (mine) warnings.push(`Its input is out of date: ${whyOld(mine)} Run ${numberOf(mine.from)} first, then this cell.`)
    for (const l of sequence.links) {
      const from = snapshot?.states[l.from]?.state
      if (l.to === cellId && l.certain && from === 'not_run') warnings.push(`It used ${l.names.join(', ')} from ${numberOf(l.from)}, which has not run in this kernel. The value is left from elsewhere.`)
    }
    for (const m of sequence.missing[cellId] ?? []) warnings.push(`It used ${m.name}, which no cell above defines${m.definedBelow ? `; ${numberOf(m.definedBelow)} below does` : ''}. It will fail in a fresh kernel.`)
    const reach = new Set(sequence.links.filter((l) => l.from === cellId && l.certain).map((l) => l.to))
    const out = [...old.keys()].filter((id) => id !== cellId && (reach.has(id) || old.get(id)?.from === cellId)).map(numberOf)
    return { ...(warnings.length ? { warnings } : {}), ...(out.length ? { nowOutOfDate: out } : {}) }
  }
}
