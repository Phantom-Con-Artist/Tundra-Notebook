import type { RunStatus } from './discipline'
import type { CellType } from './types'

export type CheckpointReason = 'saved' | 'restored' | 'deleted' | 'agent'

/** One version of a cell that can be put back. */
export interface CellVersion {
  id: string
  kind: 'run' | 'checkpoint'
  at: string
  code: string
  /** Runs in a row of exactly this code. */
  runs: number
  status?: RunStatus
  durationMs?: number | null
  author?: string
  reason?: CheckpointReason
}

export interface DeletedCell {
  cellId: string
  cellType: CellType
  at: string
  code: string
}

/** How a notebook's cells differ from a commit. Outputs are not part of commits. */
export interface CellChange {
  kind: 'added' | 'removed' | 'changed' | 'moved'
  cellId: string
  cellType: CellType
  before: string
  after: string
}

export interface GitCommit {
  hash: string
  author: string
  at: string
  message: string
}

export interface GitStatus {
  /** Git itself was not found. */
  available: boolean
  root: string | null
  /** Where a repository would be made, when there is none. */
  initAt: string | null
  branch: string
  /** The file a commit holds: the .nb.py, or the .ipynb for other languages. */
  file: string
  /** The .ipynb in the last commit that the next one leaves out in favour of the .nb.py. */
  /** Where the file is in the repository. */
  path: string
  replaces: string | null
  /** What happened to the .nb.py outside Tundra: changed there, on both sides, merge marks, or not readable. */
  outside: { kind: 'theirs' | 'both' | 'conflict' | 'foreign'; changes: CellChange[] } | null
  /** The notebook is in the last commit. */
  tracked: boolean
  changes: CellChange[]
  /** Notebook settings differ, though no cell does. */
  otherChanges: boolean
  /** Why committing is not possible right now. */
  blocked: string | null
}

export interface ExportResult {
  path: string
  notes: string[]
  pins: string[]
}

export interface DiffLine {
  kind: 'same' | 'add' | 'del'
  text: string
}

const MAX_LINES = 1500

/** Line differences, for reading. Very long texts are shown as replaced. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n')
  const b = after === '' ? [] : after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const x = a.slice(start, a.length - end)
  const y = b.slice(start, b.length - end)
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }))
  if (x.length > MAX_LINES || y.length > MAX_LINES) {
    for (const text of x) out.push({ kind: 'del', text })
    for (const text of y) out.push({ kind: 'add', text })
  } else {
    const t = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1))
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--) t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
    let i = 0
    let j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        out.push({ kind: 'same', text: x[i] })
        i++
        j++
      } else if (i < x.length && (j >= y.length || t[i + 1][j] >= t[i][j + 1])) out.push({ kind: 'del', text: x[i++] })
      else out.push({ kind: 'add', text: y[j++] })
    }
  }
  for (let i = a.length - end; i < a.length; i++) out.push({ kind: 'same', text: a[i] })
  return out
}

/** A cell both sides of a merge changed in ways that do not fit together. */
export interface CellConflict {
  cellId: string
  cellType: CellType
  /** Both changed it, or one deleted what the other changed. */
  why: 'both' | 'deletedHere' | 'deletedThere'
  base: string
  ours: string
  theirs: string
}

export type MergeChoice = { pick: 'ours' | 'theirs' | 'both' } | { pick: 'text'; text: string }
/** By cell id. */
export type MergeChoices = Record<string, MergeChoice>

export interface GitBranch {
  name: string
  current: boolean
  hash: string
  at: string
  message: string
  /** Checked out in another folder, so it cannot be used here. */
  elsewhere: boolean
}

/** What merging a branch would do. Nothing has happened yet. */
export interface MergePreview {
  kind: 'nothing' | 'follow' | 'merge'
  /** Both tips, so that what is merged is what was shown. */
  head: string
  other: string
  commits: number
  files: string[]
  /** Cells to choose between, by notebook. */
  conflicts: Array<{ file: string; cells: CellConflict[] }>
  /** Files that are not notebooks and conflict. Only a terminal can merge these. */
  others: string[]
}

export interface SetAside {
  hash: string
  message: string
  at: string
  /** Files in it besides this notebook. */
  otherFiles: number
}

/** A notebook's repository and its remote, as known here without asking it. */
export interface RemoteFacts {
  branch: string | null
  remotes: string[]
  /** The remote a push or pull would use, if that is clear. */
  remote: string | null
  /** The remote branch this one follows, such as origin/main. */
  upstream: string | null
  /** Commits here that the remote lacks, and the other way round, as of the last fetch. */
  ahead: number
  behind: number
  /** Whether the person trusted what this repository runs, and whether that has changed since. */
  trust: 'unknown' | 'trusted' | 'changed'
  /** What real git would run or send here: hooks, helpers, addresses (without passwords). */
  programs: string[]
  fingerprint: string
}
