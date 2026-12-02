import type { CellLink, DisciplineSnapshot } from './discipline'
import { noteWord, sayNote, topNote } from './kernel-notes'
import { EMPTY, oldInputs, whyOld } from './sequence'

/** What a reader of a cell's output must know: one word, and why. */
export interface Doubt {
  word: string
  say: string
  /** error: it would fail, or it failed; warning: it may not be true. */
  level: 'error' | 'warning'
}

interface CellLike {
  id: string
  cell_type: string
  source: string
  outputs: ReadonlyArray<{ output_type: string; ename?: unknown }>
}

/**
 * For every code cell whose output cannot simply be believed, the reason, as the screen gives it:
 * its own state, an input that changed, what the kernel holds, or output saved from other code.
 * Exports and agents read the same list, so they never say less than the screen.
 */
export function doubts(cells: ReadonlyArray<CellLike>, snapshot: DisciplineSnapshot | null, old?: Map<string, CellLink>): Map<string, Doubt> {
  const out = new Map<string, Doubt>()
  if (!snapshot) return out
  const sequence = snapshot.sequence ?? EMPTY
  const inputs = old ?? oldInputs(sequence, sequence.order ?? [], snapshot.states)
  const number = new Map(cells.map((c, i) => [c.id, i + 1]))
  const cellNo = (id: string): number | null => number.get(id) ?? null
  for (const c of cells) {
    if (c.cell_type !== 'code') continue
    const d = doubtOf(c, snapshot, inputs.get(c.id), inputs, cellNo)
    if (d) out.set(c.id, d)
  }
  return out
}

/**
 * Another run changed this output through a display handle, and that run no longer stands:
 * it was superseded, its cell is gone or changed, or its own input is old.
 */
export function updatedBy(snapshot: DisciplineSnapshot | null, id: string, old: ReadonlyMap<string, unknown>): string | null {
  const s = snapshot?.states[id]
  if (s?.outputFrom === undefined) return null
  const by = s.outputFrom
  return s.outputSuperseded || snapshot!.states[by]?.state !== 'fresh' || old.has(by) ? by : null
}

/**
 * The word a fresh cell gets, cheaply, for views that update during a run (Truth, tab rings):
 * the same order as doubts(), without reading outputs beyond whether there are any.
 */
export function freshWord(snapshot: DisciplineSnapshot | null, id: string, old: ReadonlyMap<string, unknown>, shows: boolean): { word: string; level: 'error' | 'warning' } | null {
  if (old.has(id)) return { word: 'OLD INPUT', level: 'warning' }
  const notes = snapshot?.kernel?.notes[id]
  const top = notes?.length ? topNote(notes) : null
  if (top?.level === 'error') return { word: noteWord(notes!)!.word, level: 'error' }
  if (shows && updatedBy(snapshot, id, old) !== null) return { word: 'UPDATED', level: 'warning' }
  return top ? { word: noteWord(notes!)!.word, level: 'warning' } : null
}

export function sayUpdated(by: string, at: number | null): string {
  return by && at ? `Cell ${at} updated this output, and that run of cell ${at} no longer stands.` : 'A run that no longer stands updated this output.'
}

function doubtOf(c: CellLike, snapshot: DisciplineSnapshot, old: CellLink | undefined, inputs: ReadonlyMap<string, unknown>, cellNo: (id: string) => number | null): Doubt | null {
  const state = snapshot.states[c.id]
  const shows = c.outputs.length > 0
  if (!state) return null
  const notes = snapshot.kernel?.notes[c.id] ?? []
  const top = topNote(notes)
  const note = (): Doubt | null => (top ? { word: noteWord(notes)!.word, say: sayNote(top, cellNo), level: top.level === 'error' ? 'error' : 'warning' } : null)
  // An empty cell shows nothing to doubt, but it may have left names in the kernel
  if (!c.source.trim() && !shows) return note()
  switch (state.state) {
    case 'running':
      return { word: 'RUNNING', say: shows ? 'Still running when this was written; the output may be partial.' : 'Still running when this was written.', level: 'warning' }
    case 'queued':
      return { word: 'QUEUED', say: shows ? 'Waiting to run when this was written; the output is from an earlier run.' : 'Waiting to run when this was written.', level: 'warning' }
    case 'error': {
      const failed = c.outputs.find((o) => o.output_type === 'error')
      return { word: 'ERROR', say: `Failed when it last ran${failed && typeof failed.ename === 'string' ? `: ${failed.ename}` : ''}${state.edited ? '; the code changed since' : ''}.`, level: 'error' }
    }
    case 'stale':
      return { word: 'STALE', say: shows ? 'The code changed after this output.' : 'The code changed after it last ran.', level: 'warning' }
  }
  if (old) return { word: 'OLD INPUT', say: whyOld(old), level: 'warning' }
  // It would fail from the top: that outranks the rest
  if (top?.level === 'error') return note()
  const by = shows ? updatedBy(snapshot, c.id, inputs) : null
  if (by !== null) return { word: 'UPDATED', say: sayUpdated(by, by ? cellNo(by) : null), level: 'warning' }
  if (top) return note()
  // Saved output whose code still matches is the notebook as it was saved: said once, not on every cell
  if (state.state === 'not_run' && shows && state.savedCodeMatches === false) return { word: 'NOT RUN', say: 'Saved output, from different code.', level: 'warning' }
  return null
}

/** One line for saved output from an earlier session that still matches its code, or null. */
export function savedNote(cells: ReadonlyArray<CellLike>, snapshot: DisciplineSnapshot | null): string | null {
  const n = cells.filter((c) => c.cell_type === 'code' && c.outputs.length > 0 && snapshot?.states[c.id]?.state === 'not_run' && snapshot.states[c.id]?.savedCodeMatches !== false).length
  return n ? `${n} ${n === 1 ? 'cell shows' : 'cells show'} saved output from an earlier session, not run in this kernel.` : null
}

/** One line per kind of doubt, for the notes shown after an export. */
export function doubtNotes(found: Map<string, Doubt>): string[] {
  const count = new Map<string, number>()
  for (const d of found.values()) count.set(d.word, (count.get(d.word) ?? 0) + 1)
  const cells = (n: number): string => `${n} ${n === 1 ? 'cell' : 'cells'}`
  const SAY: Record<string, (n: number) => string> = {
    RUNNING: (n) => `${cells(n)} still running; ${n === 1 ? 'its output' : 'their outputs'} may be partial.`,
    QUEUED: (n) => `${cells(n)} waiting to run.`,
    ERROR: (n) => `${cells(n)} failed when last run.`,
    STALE: (n) => `${cells(n)} changed after running.`,
    'OLD INPUT': (n) => `${cells(n)} with old input: a value ${n === 1 ? 'it' : 'they'} used changed after ${n === 1 ? 'it' : 'they'} ran.`,
    UNDEFINED: (n) => `${cells(n)} ${n === 1 ? 'uses' : 'use'} a name nothing above makes.`,
    'OLD VALUE': (n) => `${cells(n)} ${n === 1 ? 'reads' : 'read'} a value the kernel has from another cell or an older run.`,
    GHOST: (n) => `${cells(n)} left names in the kernel that no cell makes now.`,
    UPDATED: (n) => `${cells(n)} ${n === 1 ? 'shows' : 'show'} output another cell updated, and that cell is not as it ran any more.`,
    'NOT RUN': (n) => `${cells(n)} ${n === 1 ? 'shows' : 'show'} saved output from different code.`
  }
  return [...count].map(([word, n]) => `${SAY[word]?.(n) ?? `${cells(n)}: ${word}`} Marked in the file.`)
}
