import { createHash } from 'crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { RunRecord, RunStatus } from '@shared/discipline'
import type { CellOutput } from '@shared/types'

export interface BeginRun {
  runId: string
  notebookId: string
  sessionId: string
  cellId: string
  kernelLifeId: string
  code: string
  author: string
}

export interface FinishRun {
  status: Exclude<RunStatus, 'running'>
  durationMs?: number
  outputs?: CellOutput[]
}

const MAX_HISTORY_BYTES = 500 * 1024 * 1024
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024
const PRUNE_EVERY = 50

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Append-only history of every execution. History must never stop a cell from
 * running, so writes report failure through `healthy` instead of throwing.
 */
export class RunLedger {
  private ok = true
  private sincePrune = 0

  constructor(private readonly db: DatabaseSync) {
    this.attempt(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS ledger_runs (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL UNIQUE,
          notebook_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          cell_id TEXT NOT NULL,
          kernel_life_id TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          semantic_hash TEXT,
          author TEXT NOT NULL,
          started_at TEXT NOT NULL,
          duration_ms REAL,
          status TEXT NOT NULL,
          output_hash TEXT
        );
        CREATE INDEX IF NOT EXISTS ledger_runs_cell ON ledger_runs (notebook_id, cell_id, seq);
        CREATE INDEX IF NOT EXISTS ledger_runs_code ON ledger_runs (code_hash);
        CREATE INDEX IF NOT EXISTS ledger_runs_output ON ledger_runs (output_hash);
        CREATE TABLE IF NOT EXISTS ledger_content (
          hash TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          size INTEGER NOT NULL
        );
        UPDATE ledger_runs SET status = 'lost' WHERE status = 'running';
      `)
    })
  }

  get healthy(): boolean {
    return this.ok
  }

  begin(run: BeginRun): void {
    this.attempt(() => {
      this.db
        .prepare(
          `INSERT INTO ledger_runs
             (run_id, notebook_id, session_id, cell_id, kernel_life_id, code_hash, author, started_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running')`
        )
        .run(
          run.runId,
          run.notebookId,
          run.sessionId,
          run.cellId,
          run.kernelLifeId,
          this.putContent(run.code),
          run.author,
          new Date().toISOString()
        )
    })
  }

  setSemanticHash(runId: string, hash: string): void {
    this.attempt(() => {
      this.db
        .prepare('UPDATE ledger_runs SET semantic_hash = ? WHERE run_id = ? AND semantic_hash IS NULL')
        .run(hash, runId)
    })
  }

  finish(runId: string, end: FinishRun): void {
    this.attempt(() => {
      const open = this.db
        .prepare("SELECT 1 FROM ledger_runs WHERE run_id = ? AND status = 'running'")
        .get(runId)
      if (!open) return
      let outputHash: string | null = null
      if (end.outputs) {
        const json = JSON.stringify(end.outputs)
        outputHash = json.length > MAX_OUTPUT_BYTES ? hashText(json) : this.putContent(json)
      }
      this.db
        .prepare(
          `UPDATE ledger_runs SET status = ?, duration_ms = ?, output_hash = ?
           WHERE run_id = ? AND status = 'running'`
        )
        .run(end.status, end.durationMs ?? null, outputHash, runId)
      if (++this.sincePrune >= PRUNE_EVERY) {
        this.sincePrune = 0
        this.prune()
      }
    })
  }

  listCellRuns(notebookId: string, cellId: string, limit = 50): RunRecord[] {
    return (
      this.attempt(() =>
        this.db
          .prepare(
            `SELECT r.run_id AS runId, r.notebook_id AS notebookId, r.session_id AS sessionId,
                    r.cell_id AS cellId, r.kernel_life_id AS kernelLifeId, r.code_hash AS codeHash,
                    r.semantic_hash AS semanticHash, c.content AS code, r.author AS author,
                    r.started_at AS startedAt, r.duration_ms AS durationMs, r.status AS status,
                    r.output_hash AS outputHash
             FROM ledger_runs r LEFT JOIN ledger_content c ON c.hash = r.code_hash
             WHERE r.notebook_id = ? AND r.cell_id = ? ORDER BY r.seq DESC LIMIT ?`
          )
          .all(notebookId, cellId, limit)
          .map((row) => ({ ...row }) as unknown as RunRecord)
      ) ?? []
    )
  }

  getContent(hash: string): string | null {
    const row = this.attempt(
      () =>
        this.db.prepare('SELECT content FROM ledger_content WHERE hash = ?').get(hash) as
          | { content: string }
          | undefined
    )
    return row?.content ?? null
  }

  clear(): void {
    this.attempt(() => {
      this.db.exec("DELETE FROM ledger_runs; DELETE FROM ledger_content")
    })
  }

  /** Remove oldest finished runs until stored content fits. */
  prune(maxBytes = MAX_HISTORY_BYTES): void {
    this.attempt(() => {
      while (this.contentBytes() > maxBytes) {
        const removed = this.db
          .prepare(
            `DELETE FROM ledger_runs WHERE seq IN
               (SELECT seq FROM ledger_runs WHERE status <> 'running' ORDER BY seq LIMIT
                 (SELECT MAX(1, COUNT(*) / 20) FROM ledger_runs))`
          )
          .run()
        this.dropUnusedContent()
        if (Number(removed.changes) === 0) break
      }
    })
  }

  private contentBytes(): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM ledger_content').get()
    return Number((row as { n: number }).n)
  }

  private dropUnusedContent(): void {
    this.db.exec(`DELETE FROM ledger_content WHERE
      NOT EXISTS (SELECT 1 FROM ledger_runs WHERE code_hash = ledger_content.hash) AND
      NOT EXISTS (SELECT 1 FROM ledger_runs WHERE output_hash = ledger_content.hash)`)
  }

  private putContent(content: string): string {
    const hash = hashText(content)
    this.db
      .prepare('INSERT OR IGNORE INTO ledger_content (hash, content, size) VALUES (?, ?, ?)')
      .run(hash, content, Buffer.byteLength(content))
    return hash
  }

  private attempt<T>(fn: () => T): T | undefined {
    try {
      const result = fn()
      this.ok = true
      return result
    } catch {
      this.ok = false
      return undefined
    }
  }
}
