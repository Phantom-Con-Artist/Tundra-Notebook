export type RunStatus = 'running' | 'ok' | 'error' | 'abort' | 'lost'
export type CellState = 'not_run' | 'queued' | 'running' | 'fresh' | 'stale' | 'error'

/** One difference between the code the kernel ran and the code on screen. */
export interface StateMark {
  kind: 'changed' | 'new' | 'moved' | 'removed'
  /** 1-based lines in the current source. For `removed`, the line it used to follow (0 = top). */
  line: number
  endLine: number
  /** The code that ran. Absent for `new` and `moved`. */
  ranSource?: string
  /** Replacing whole lines is only safe when no other statement shares them. */
  revertible: boolean
}

export interface CellDisciplineState {
  cellId: string
  state: CellState
  /** Identifies the source these marks were computed for. */
  sourceKey: string
  marks: StateMark[]
  queuePosition?: number
  /** For not_run cells with saved output: does the code still match it? */
  savedCodeMatches?: boolean
  /** Another cell changed this output after it ran, through a display handle ('' when no cell can be named). */
  outputFrom?: string
  /** The run that changed it is no longer that cell's latest, or that cell is gone. */
  outputSuperseded?: boolean
  /** The code changed since the run this state is about (said for failed cells, whose state stays 'error'). */
  edited?: boolean
}

/** The state of a whole notebook: whatever needs the person most. */
const NEED: CellState[] = ['running', 'queued', 'error', 'stale', 'not_run', 'fresh']
export function worstState(states: Iterable<CellState>): CellState {
  const present = new Set(states)
  return NEED.find((s) => present.has(s)) ?? 'not_run'
}

/**
 * One cell uses names another provides.
 * `ran`: the runs in this kernel happened in that order.
 * `planned`: the code says so, but the runs have not happened yet.
 * `old`: the provider ran again after this cell used it.
 * `other`: in this kernel the name last came from a different cell.
 */
export interface CellLink {
  from: string
  to: string
  names: string[]
  /** The cell reads the name as it runs, not later inside a function or a branch. */
  certain: boolean
  /** Not certain, but read as the cell runs, on a branch or in a loop: not only inside a function. */
  branch?: boolean
  /** It reaches this cell through a function that cell defines. */
  via?: string
  status: 'ran' | 'planned' | 'old' | 'other'
  /** For `other`: the cell the kernel's value came from. */
  actual?: string
}

/** One name, across the notebook and this kernel. */
export interface NameUse {
  /** Cells that write or change it, from the top. */
  writers: string[]
  readers: string[]
  /** Runs in this kernel that wrote or changed it. */
  changes: number
  /** Order of the last such run; larger is later. */
  last: number
}

/** What a cell is mainly there to do, guessed from its calls. For drawing only. */
export type CellRole = 'setup' | 'load' | 'define' | 'work' | 'model' | 'show' | 'save' | 'check'

export interface CellDoes {
  role: CellRole
  imports: string[]
  /** Names it leaves for others, without imports. */
  makes: string[]
}

export interface Sequence {
  cells?: Record<string, CellDoes>
  names?: Record<string, NameUse>
  /** What each cell imports. */
  modules?: Record<string, string[]>
  /** Code cells, from the top. */
  order?: string[]
  links: CellLink[]
  /** Names used with nothing above to provide them. */
  missing: Record<string, Array<{ name: string; definedBelow: string | null }>>
  /** Cells that can change any name, so links across them are not certain. */
  opaque: string[]
}

export interface DisciplineSnapshot {
  sessionId: string
  notebookId: string
  states: Record<string, CellDisciplineState>
  sequence?: Sequence
  kernel?: KernelView
  checksAvailable: boolean
  historyAvailable: boolean
}

export interface RunRecord {
  runId: string
  notebookId: string
  sessionId: string
  cellId: string
  kernelLifeId: string
  codeHash: string
  semanticHash: string | null
  code: string | null
  author: string
  startedAt: string
  durationMs: number | null
  status: RunStatus
  outputHash: string | null
}

/** Cheap, synchronous content key (FNV-1a plus length). Not for security. */
export function sourceKey(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  }
  return `${text.length}:${(h >>> 0).toString(36)}`
}

/**
 * What the kernel holds, set against the notebook.
 * `ghost`: the kernel holds a name that no cell in the notebook makes any more.
 * `old_value`: a name read here holds a value from another cell than the one above that makes it,
 * from this cell's own earlier run, or from an older version of the right cell.
 * `undefined`: nothing above makes a name read here; it works now only if the kernel holds it.
 */
export interface KernelNote {
  kind: 'ghost' | 'old_value' | 'undefined'
  name: string
  /** The cell the kernel's value came from, when there is one. */
  from?: string
  why: 'deleted' | 'edited' | 'other' | 'self' | 'older' | 'held' | 'nowhere' | 'later' | 'rerun' | 'gone' | 'failed' | 'compounded'
  /** `info`: true, but about a cell that ran as it should; said when asked, not shown in the margin. */
  level: 'info' | 'warning' | 'error'
}

/** A name the kernel holds, and the cell whose run made it last. */
export interface HeldName {
  cell: string
  /** Order of that run in this kernel life. */
  order: number
}

export interface KernelView {
  /** Whether the kernel reports what runs write; without it, nothing here is known. */
  watching: boolean | null
  held: Record<string, HeldName>
  notes: Record<string, KernelNote[]>
  ghosts: Array<{ name: string; from: string; why: 'deleted' | 'edited' }>
}
