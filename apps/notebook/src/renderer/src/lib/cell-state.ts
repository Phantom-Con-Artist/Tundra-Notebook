import type { CellDisciplineState, CellState, DisciplineSnapshot } from '@shared/discipline'

export interface StateLook {
  /** Empty for fresh: a healthy cell shows only its closed ring. */
  label: string
  /** What the ring looks like, so no state depends on color. */
  shape: string
  color: string
}

const LOOKS: Record<CellState, StateLook> = {
  fresh: { label: '', shape: 'closed', color: 'var(--fresh)' },
  stale: { label: 'STALE', shape: 'open', color: 'var(--stale)' },
  error: { label: 'ERROR', shape: 'broken', color: 'var(--error)' },
  running: { label: 'RUNNING', shape: 'turning arc', color: 'var(--running)' },
  queued: { label: 'QUEUED', shape: 'dotted', color: 'var(--running)' },
  not_run: { label: 'NOT RUN', shape: 'dashed', color: 'var(--idle)' }
}

export function lookOf(state: CellDisciplineState): StateLook {
  const look = LOOKS[state.state]
  return state.queuePosition ? { ...look, label: `${look.label} ${state.queuePosition}` } : look
}

/** One plain sentence: what happened, and what to do if anything. */
export function explain(state: CellDisciplineState): string {
  switch (state.state) {
    case 'fresh':
      return 'Output matches this code.'
    case 'stale':
      return 'The code changed after it ran. Run it to update the output.'
    case 'error':
      return 'The last run did not finish. Fix the code and run it again.'
    case 'running':
      return state.marks.length
        ? 'Running the earlier code. Your edits are not included.'
        : 'Running now.'
    case 'queued':
      return 'Waiting for earlier cells to finish.'
    case 'not_run':
      if (state.savedCodeMatches === true)
        return 'Not run in this kernel. The saved output came from this code.'
      if (state.savedCodeMatches === false)
        return 'Not run in this kernel. The saved output came from different code.'
      return 'Not run in this kernel.'
  }
}

/** Where the output below a cell came from, when it is not from this run of this code. */
export function outputNote(state: CellDisciplineState | undefined): string {
  if (state?.state === 'stale') return 'Output is from the code that ran before this edit'
  if (state?.state !== 'not_run') return ''
  if (state.savedCodeMatches === true) return 'Saved output, from this code'
  if (state.savedCodeMatches === false) return 'Saved output, from different code'
  return 'Saved output'
}

export interface TruthPart {
  text: string
  tone: 'running' | 'error' | 'stale' | 'idle'
}

/** What needs the person, most urgent first. Empty when everything is current. */
export function truthParts(states: CellState[]): TruthPart[] {
  const n = (s: CellState): number => states.filter((x) => x === s).length
  const errors = n('error')
  const parts: Array<[number, string, TruthPart['tone']]> = [
    [n('running') + n('queued'), 'running', 'running'],
    [errors, errors === 1 ? 'error' : 'errors', 'error'],
    [n('stale'), 'stale', 'stale'],
    [n('not_run'), 'not run', 'idle']
  ]
  return parts.filter(([count]) => count).map(([count, word, tone]) => ({ text: `${count} ${word}`, tone }))
}

/** States of the code cells that hold code, in notebook order. */
export function codeStates(
  cells: ReadonlyArray<{ id: string; cell_type: string; source: string; outputs?: ReadonlyArray<unknown> }>,
  snapshot: DisciplineSnapshot | null
): Array<{ id: string; state: CellState }> {
  return cells
    // An emptied cell that still shows output counts: that output came from code that is gone
    // and so does one that left names in the kernel
    .filter((c) => c.cell_type === 'code' && (c.source.trim() || (c.outputs?.length ?? 0) > 0 || (snapshot?.kernel?.notes[c.id]?.length ?? 0) > 0))
    .map((c) => ({ id: c.id, state: snapshot?.states[c.id]?.state ?? 'not_run' }))
}
