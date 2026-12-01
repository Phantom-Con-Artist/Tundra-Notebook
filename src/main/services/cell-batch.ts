import { randomUUID } from 'crypto'
import { sourceKey } from '@shared/discipline'
import type { CellType, NotebookCell } from '@shared/types'

export interface CellRefArg {
  cellId?: string
  index?: number
}

/** One step of a change that spans cells. Cells are named as they were before the change. */
export type BatchOp = CellRefArg & { version?: string } & (
    | { op: 'edit'; source: string }
    | { op: 'replace'; find: string; with: string }
    | { op: 'insert'; source: string; cellType?: 'code' | 'markdown'; place?: 'before' | 'after' }
    | { op: 'delete' }
    | { op: 'move'; place: 'before' | 'after'; target: CellRefArg }
    | { op: 'type'; cellType: 'code' | 'markdown' }
    | { op: 'split'; line: number }
    | { op: 'merge'; nextVersion?: string }
  )

export interface BatchResult {
  cells: NotebookCell[]
  /** Every cell whose text, kind or place changed, and the new ones. */
  touched: string[]
  removed: string[]
}

/** What an agent quotes back, to prove it edits the text it read. */
export const versionOf = (c: Pick<NotebookCell, 'source' | 'cell_type'>): string => sourceKey(`${c.cell_type}\n${c.source}`)

export class BatchError extends Error {}

/**
 * All of it or none of it. Nothing here touches the notebook: the caller puts the
 * result in place as one change.
 */
export function applyBatch(before: NotebookCell[], ops: BatchOp[], author: string): BatchResult {
  const cells = before.map((c) => c)
  const touched = new Set<string>()
  const removed = new Set<string>()
  const say = (i: number): string => `Step ${i + 1}`

  const find = (ref: CellRefArg, step: number): NotebookCell => {
    const id = ref.cellId ?? (ref.index !== undefined ? before[ref.index]?.id : undefined)
    if (id === undefined) throw new BatchError(`${say(step)}: no cell has that index. Pass a cellId or an index from tundra_read_notebook.`)
    const cell = cells.find((c) => c.id === id)
    if (!cell) throw new BatchError(`${say(step)}: ${removed.has(id) ? 'an earlier step removed that cell' : 'there is no cell with that id'}.`)
    return cell
  }
  const put = (cell: NotebookCell, change: Partial<NotebookCell>): void => {
    const at = cells.findIndex((c) => c.id === cell.id)
    cells[at] = { ...cell, ...change, metadata: { ...cell.metadata, tundra: { ...cell.metadata.tundra, lastEditedBy: author } } }
    touched.add(cell.id)
  }
  const fresh = (cell_type: CellType, source: string): NotebookCell => ({
    id: randomUUID(),
    cell_type,
    source,
    metadata: { tundra: { lastEditedBy: author } },
    execution_count: null,
    outputs: []
  })

  ops.forEach((o, i) => {
    if (o.op === 'insert' && o.cellId === undefined && o.index === undefined) {
      const cell = fresh(o.cellType ?? 'code', o.source)
      cells.push(cell)
      touched.add(cell.id)
      return
    }
    const cell = find(o, i)
    if (o.version !== undefined) {
      const was = before.find((c) => c.id === cell.id)
      if (was && versionOf(was) !== o.version) {
        throw new BatchError(`${say(i)}: cell ${before.indexOf(was) + 1} changed since you read it. Read it again, then retry. Nothing was changed.`)
      }
    }
    const at = cells.findIndex((c) => c.id === cell.id)
    switch (o.op) {
      case 'edit':
        if (cell.source !== o.source) put(cell, { source: o.source })
        break
      case 'replace': {
        if (o.find === '') throw new BatchError(`${say(i)}: "find" is empty.`)
        const count = cell.source.split(o.find).length - 1
        if (count !== 1) throw new BatchError(`${say(i)}: the text to find occurs ${count === 0 ? 'nowhere' : `${count} times`} in that cell. It must occur exactly once.`)
        const where = cell.source.indexOf(o.find)
        put(cell, { source: cell.source.slice(0, where) + o.with + cell.source.slice(where + o.find.length) })
        break
      }
      case 'insert': {
        const added = fresh(o.cellType ?? 'code', o.source)
        cells.splice(o.place === 'before' ? at : at + 1, 0, added)
        touched.add(added.id)
        break
      }
      case 'delete':
        cells.splice(at, 1)
        touched.delete(cell.id)
        removed.add(cell.id)
        break
      case 'move': {
        const target = find(o.target, i)
        if (target.id === cell.id) throw new BatchError(`${say(i)}: a cell cannot move next to itself.`)
        cells.splice(at, 1)
        const to = cells.findIndex((c) => c.id === target.id)
        cells.splice(o.place === 'before' ? to : to + 1, 0, cell)
        touched.add(cell.id)
        break
      }
      case 'type':
        if (cell.cell_type !== o.cellType) {
          put(cell, { cell_type: o.cellType, ...(o.cellType === 'code' ? {} : { outputs: [], execution_count: null }) })
        }
        break
      case 'split': {
        const lines = cell.source.split('\n')
        if (!Number.isInteger(o.line) || o.line < 2 || o.line > lines.length) throw new BatchError(`${say(i)}: line ${o.line} cannot start a new cell; that cell has ${lines.length} lines.`)
        put(cell, { source: lines.slice(0, o.line - 1).join('\n').replace(/\n+$/, '') })
        const tail = fresh(cell.cell_type, lines.slice(o.line - 1).join('\n'))
        cells.splice(at + 1, 0, tail)
        touched.add(tail.id)
        break
      }
      case 'merge': {
        const next = cells[at + 1]
        if (!next) throw new BatchError(`${say(i)}: there is no cell below to merge with.`)
        // The cell below disappears, so its text must be the text that was read too
        if (o.version !== undefined && o.nextVersion === undefined) throw new BatchError(`${say(i)}: pass nextVersion, the version of the cell below, as well.`)
        const below = before.find((c) => c.id === next.id)
        if (o.nextVersion !== undefined && below && versionOf(below) !== o.nextVersion) {
          throw new BatchError(`${say(i)}: cell ${before.indexOf(below) + 1} changed since you read it. Read it again, then retry. Nothing was changed.`)
        }
        if (next.cell_type !== cell.cell_type) throw new BatchError(`${say(i)}: a code cell and a text cell cannot be merged.`)
        put(cell, { source: [cell.source, next.source].filter((s) => s.trim()).join('\n\n') })
        cells.splice(at + 1, 1)
        touched.delete(next.id)
        removed.add(next.id)
      }
    }
  })
  const known = new Set(before.map((c) => c.id))
  return { cells, touched: [...touched], removed: [...removed].filter((id) => known.has(id)) }
}

interface Batch {
  id: string
  sessionId: string
  notebookId: string
  before: NotebookCell[]
  after: NotebookCell[]
}

const KEEP = 50

/** Changes that can be taken back as one. */
export class BatchLog {
  private batches: Batch[] = []

  record(sessionId: string, notebookId: string, before: NotebookCell[], after: NotebookCell[]): string {
    const id = randomUUID().slice(0, 8)
    this.batches = [...this.batches.slice(1 - KEEP), { id, sessionId, notebookId, before, after }]
    return id
  }

  /**
   * The cells as they were before, keeping whatever happened since in cells the
   * batch did not touch. Refuses rather than undo somebody else's work.
   */
  undo(sessionId: string, notebookId: string, id: string | undefined, now: NotebookCell[]): { cells: NotebookCell[]; touched: string[] } {
    const batch = [...this.batches].reverse().find((b) => b.sessionId === sessionId && b.notebookId === notebookId && (id === undefined || b.id === id))
    if (!batch) throw new BatchError('There is no such change to undo in this notebook.')
    const was = new Map(batch.before.map((c) => [c.id, c]))
    const became = new Map(batch.after.map((c) => [c.id, c]))
    const is = new Map(now.map((c) => [c.id, c]))
    const same = (a: NotebookCell, b: NotebookCell): boolean => a.source === b.source && a.cell_type === b.cell_type
    const moved = batch.before.map((c) => c.id).join() !== batch.after.map((c) => c.id).join()
    if (moved && batch.after.map((c) => c.id).join() !== now.map((c) => c.id).join()) {
      throw new BatchError('Cells were added, removed or moved since. Undo it by hand, or use tundra_cell_history.')
    }
    for (const c of batch.after) {
      const before = was.get(c.id)
      const current = is.get(c.id)
      const changed = !before || !same(before, c)
      if (changed && current && !same(current, c)) {
        throw new BatchError(`Cell ${now.indexOf(current) + 1} changed since. Nothing was undone.`)
      }
      if (changed && before && !current) throw new BatchError('A cell this change edited was deleted since. Nothing was undone.')
    }
    const back = (c: NotebookCell): NotebookCell => {
      const current = is.get(c.id)
      if (!current) return c
      const after = became.get(c.id)
      // Output and run counts stay as they are now; the state says they are old
      return after && !same(c, after) ? { ...current, source: c.source, cell_type: c.cell_type, ...(c.cell_type === 'code' ? {} : { outputs: [], execution_count: null }) } : current
    }
    const cells = moved ? batch.before.map(back) : now.map((c) => (was.has(c.id) ? back(was.get(c.id)!) : c))
    this.batches = this.batches.filter((b) => b !== batch)
    return { cells, touched: cells.filter((c) => is.get(c.id) !== c).map((c) => c.id) }
  }
}

export interface Hit {
  cell: number
  cellId: string
  kind: CellType
  line: number
  text: string
}

const MAX_HITS = 200
const MAX_PATTERN = 500

/** Lines that hold the text. Plain text only: a pattern from an agent must not be able to stall the app. */
export function searchCells(cells: NotebookCell[], query: string, matchCase: boolean, kind?: CellType): Hit[] {
  const q = query.slice(0, MAX_PATTERN)
  const needle = matchCase ? q : q.toLowerCase()
  const hits: Hit[] = []
  if (!needle) return hits
  cells.forEach((c, i) => {
    if (kind && c.cell_type !== kind) return
    c.source.split('\n').forEach((text, n) => {
      if (hits.length < MAX_HITS && (matchCase ? text : text.toLowerCase()).includes(needle)) {
        hits.push({ cell: i + 1, cellId: c.id, kind: c.cell_type, line: n + 1, text: text.slice(0, 300) })
      }
    })
  })
  return hits
}
