import type { DatabaseSync } from 'node:sqlite'
import type { CellVersion, CheckpointReason, DeletedCell } from '@shared/history'
import type { CellOutput, CellType, NotebookCell, NotebookDocument } from '@shared/types'
import { RunLedger } from './run-ledger'
import type { NotebookSession, SessionManager } from './session-manager'

const MAX_CHECKPOINTS = 200
const MAX_VERSIONS = 100
const MAX_KEPT = 200
const MAX_KEPT_CHARS = 8_000_000

interface Seen {
  notebookId: string
  cells: NotebookCell[]
}

/**
 * Versions of single cells: the code of every run, which the ledger keeps, plus
 * checkpoints of code that was about to be lost without having run.
 */
export class CellHistory {
  private seen = new Map<string, Seen>()
  /** A restore already kept what it replaces. */
  private quiet: string | null = null

  constructor(
    private readonly db: DatabaseSync,
    private readonly ledger: RunLedger,
    sessions: SessionManager
  ) {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS cell_checkpoints (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          notebook_id TEXT NOT NULL,
          cell_id TEXT NOT NULL,
          cell_type TEXT NOT NULL,
          code TEXT NOT NULL,
          reason TEXT NOT NULL,
          position INTEGER NOT NULL,
          at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS cell_checkpoints_cell ON cell_checkpoints (notebook_id, cell_id, seq);
        CREATE TABLE IF NOT EXISTS kept_outputs (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          notebook_id TEXT NOT NULL,
          cell_id TEXT NOT NULL,
          content TEXT NOT NULL,
          UNIQUE (notebook_id, cell_id)
        );
      `)
    } catch {
      // History must never stop the app from opening; calls below report nothing
    }
    for (const id of sessions.listSessionIds()) this.watch(id, sessions.getSession(id)!.store.getDocument())
    sessions.on('session_document_changed', ({ sessionId, doc }: { sessionId: string; doc: NotebookDocument }) =>
      this.watch(sessionId, doc)
    )
    sessions.on('session_closed', (id: string) => this.seen.delete(id))
  }

  versions(notebookId: string, cellId: string): CellVersion[] {
    const runs: CellVersion[] = this.ledger
      .listCellRuns(notebookId, cellId, 500)
      .filter((r) => r.code !== null)
      .map((r) => ({
        id: `run:${r.runId}`,
        kind: 'run',
        at: r.startedAt,
        code: r.code!,
        runs: 1,
        status: r.status,
        durationMs: r.durationMs,
        author: r.author
      }))
    const marks: CellVersion[] = this.rows<{ seq: number; code: string; reason: CheckpointReason; at: string }>(
      'SELECT seq, code, reason, at FROM cell_checkpoints WHERE notebook_id = ? AND cell_id = ? ORDER BY seq DESC LIMIT ?',
      notebookId,
      cellId,
      MAX_CHECKPOINTS
    ).map((r) => ({ id: `checkpoint:${r.seq}`, kind: 'checkpoint', at: r.at, code: r.code, runs: 0, reason: r.reason }))

    const out: CellVersion[] = []
    for (const v of [...marks, ...runs].sort((a, b) => b.at.localeCompare(a.at))) {
      const newer = out.at(-1)
      if (newer && newer.code === v.code) {
        // The same text twice in a row is one version; a run says more than a checkpoint
        if (newer.kind === 'run' || v.kind === 'checkpoint') newer.runs += v.runs
        else out[out.length - 1] = { ...v, runs: v.runs + newer.runs }
        continue
      }
      out.push(v)
    }
    return out.slice(0, MAX_VERSIONS)
  }

  /** Keep the code as it is now. False when the newest version already is this code. */
  checkpoint(notebookId: string, cell: NotebookCell, reason: CheckpointReason, position = 0): boolean {
    if (!cell.source.trim()) return false
    if (reason !== 'deleted' && this.versions(notebookId, cell.id)[0]?.code === cell.source) return false
    try {
      this.db
        .prepare('INSERT INTO cell_checkpoints (notebook_id, cell_id, cell_type, code, reason, position, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(notebookId, cell.id, cell.cell_type, cell.source, reason, position, new Date().toISOString())
      this.db
        .prepare(
          `DELETE FROM cell_checkpoints WHERE notebook_id = ? AND cell_id = ? AND seq NOT IN
             (SELECT seq FROM cell_checkpoints WHERE notebook_id = ? AND cell_id = ? ORDER BY seq DESC LIMIT ?)`
        )
        .run(notebookId, cell.id, notebookId, cell.id, MAX_CHECKPOINTS)
      return true
    } catch {
      return false
    }
  }

  /** What a run printed, when it was kept. */
  outputsOf(notebookId: string, cellId: string, versionId: string): CellOutput[] | null {
    const run = this.ledger.listCellRuns(notebookId, cellId, 500).find((r) => `run:${r.runId}` === versionId)
    const json = run?.outputHash ? this.ledger.getContent(run.outputHash) : null
    try {
      return json ? (JSON.parse(json) as CellOutput[]) : null
    } catch {
      return null
    }
  }

  restore(sess: NotebookSession, cellId: string, versionId: string): void {
    const doc = sess.store.getDocument()
    const version = this.versions(doc.id, cellId).find((v) => v.id === versionId)
    if (!version) throw new Error('That version is no longer kept.')
    this.put(sess, cellId, version.code)
  }

  /** The newest code that ran without an error and is not what is there now. */
  rollback(sess: NotebookSession, cellId: string): boolean {
    const doc = sess.store.getDocument()
    const now = sess.store.getCell(cellId)?.source
    const good = this.versions(doc.id, cellId).find((v) => v.status === 'ok' && v.code !== now)
    if (!good) return false
    this.put(sess, cellId, good.code)
    return true
  }

  /** Replace a cell's code, keeping what it replaces. */
  put(sess: NotebookSession, cellId: string, code: string): void {
    const doc = sess.store.getDocument()
    const cell = sess.store.getCell(cellId)
    if (!cell) throw new Error('That cell is no longer in the notebook.')
    if (cell.source === code) return
    this.checkpoint(doc.id, cell, 'restored', doc.cells.indexOf(cell))
    sess.store.updateCellSource(cellId, code, 'user')
  }

  deleted(doc: NotebookDocument): DeletedCell[] {
    const here = new Set(doc.cells.map((c) => c.id))
    return this.lastDeleted(doc.id)
      .filter((r) => !here.has(r.cellId))
      .slice(0, 50)
      .map(({ cellId, cellType, at, code }) => ({ cellId, cellType, at, code }))
  }

  /** Back where it was, under the same id, so its versions stay with it. */
  recover(sess: NotebookSession, cellId: string): void {
    const doc = sess.store.getDocument()
    const last = this.lastDeleted(doc.id).find((r) => r.cellId === cellId)
    if (!last) throw new Error('That cell is no longer kept.')
    if (doc.cells.some((c) => c.id === cellId)) return
    const cells = [...doc.cells]
    const kept = this.keptOutputs(doc.id, cellId)
    cells.splice(Math.min(last.position, cells.length), 0, {
      id: cellId,
      cell_type: last.cellType,
      source: last.code,
      metadata: kept?.metadata ?? {},
      execution_count: last.cellType === 'code' ? (kept?.execution_count ?? null) : null,
      outputs: last.cellType === 'code' ? (kept?.outputs ?? []) : [],
      ...(kept?.extra ? { extra: kept.extra } : {})
    })
    sess.store.replaceCells(cells)
  }

  clear(): void {
    this.rows('DELETE FROM cell_checkpoints')
    this.rows('DELETE FROM kept_outputs')
  }

  /** Cells that leave the notebook but may come back, such as those of another branch. */
  keepOutputs(notebookId: string, cells: NotebookCell[]): void {
    const worth = cells.filter((c) => c.outputs.length || Object.keys(c.metadata).length || Object.keys(c.extra ?? {}).length)
    if (!worth.length) return
    try {
      for (const c of worth) {
        const content = JSON.stringify({ outputs: c.outputs, execution_count: c.execution_count, metadata: c.metadata, extra: c.extra })
        if (content.length > MAX_KEPT_CHARS) continue
        this.db.prepare('INSERT OR REPLACE INTO kept_outputs (notebook_id, cell_id, content) VALUES (?, ?, ?)').run(notebookId, c.id, content)
      }
      this.db
        .prepare('DELETE FROM kept_outputs WHERE notebook_id = ? AND seq NOT IN (SELECT seq FROM kept_outputs WHERE notebook_id = ? ORDER BY seq DESC LIMIT ?)')
        .run(notebookId, notebookId, MAX_KEPT)
    } catch {
      // Output can be made again by running
    }
  }

  keptOutputs(notebookId: string, cellId: string): Pick<NotebookCell, 'outputs' | 'execution_count' | 'extra'> & { metadata?: NotebookCell['metadata'] } | null {
    const [row] = this.rows<{ content: string }>('SELECT content FROM kept_outputs WHERE notebook_id = ? AND cell_id = ?', notebookId, cellId)
    try {
      return row ? JSON.parse(row.content) : null
    } catch {
      return null
    }
  }

  /** Many cells replaced at once, for example from a commit: keep each one first. */
  keepAll(doc: NotebookDocument, next: NotebookCell[]): void {
    const byId = new Map(next.map((c) => [c.id, c]))
    doc.cells.forEach((cell, i) => {
      const after = byId.get(cell.id)
      if (!after) this.checkpoint(doc.id, cell, 'deleted', i)
      else if (after.source !== cell.source) this.checkpoint(doc.id, cell, 'restored', i)
    })
    // Only this notebook, and only the replacing that follows at once
    this.quiet = doc.id
    queueMicrotask(() => (this.quiet = null))
  }

  private lastDeleted(notebookId: string): Array<DeletedCell & { position: number }> {
    return this.rows<DeletedCell & { position: number }>(
      `SELECT cell_id AS cellId, cell_type AS cellType, at, code, position FROM cell_checkpoints
       WHERE seq IN (SELECT MAX(seq) FROM cell_checkpoints WHERE notebook_id = ? AND reason = 'deleted' GROUP BY cell_id)
       ORDER BY seq DESC LIMIT 200`,
      notebookId
    ).map((r) => ({ ...r, cellType: r.cellType as CellType }))
  }

  /** Text that disappears without the person typing over it is kept. */
  private watch(sessionId: string, doc: NotebookDocument): void {
    const before = this.seen.get(sessionId)
    if (before?.cells === doc.cells && before.notebookId === doc.id) return
    this.seen.set(sessionId, { notebookId: doc.id, cells: doc.cells })
    if (!before || before.notebookId !== doc.id || this.quiet === doc.id) return
    const now = new Map(doc.cells.map((c) => [c.id, c]))
    this.keepOutputs(doc.id, before.cells.filter((c) => !now.has(c.id)))
    before.cells.forEach((was, i) => {
      const is = now.get(was.id)
      if (is === was) return
      if (!is) this.checkpoint(doc.id, was, 'deleted', i)
      else if (is.source !== was.source && is.metadata.tundra?.lastEditedBy?.startsWith('mcp:')) {
        this.checkpoint(doc.id, was, 'agent', i)
      }
    })
  }

  private rows<T>(sql: string, ...args: Array<string | number>): T[] {
    try {
      return this.db.prepare(sql).all(...args).map((r) => ({ ...r }) as T)
    } catch {
      return []
    }
  }
}
