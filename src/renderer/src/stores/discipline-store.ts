import { equal } from '@renderer/lib/share-cells'
import { EMPTY, oldInputs } from '@renderer/lib/sequence'
import { create } from 'zustand'
import type { CellDisciplineState, CellLink, CellState, DisciplineSnapshot } from '@shared/discipline'

interface DisciplineStore {
  snapshot: DisciplineSnapshot | null
  /** Cells whose code is fresh but whose input is not. Worked out once for every view. */
  old: Map<string, CellLink>
  /** When each running cell was first seen running. */
  started: Record<string, number>
  /** Worst state of each open notebook, by session. */
  tabs: Record<string, CellState>
  setSnapshot: (snapshot: DisciplineSnapshot | null) => void
}

function findOld(s: DisciplineSnapshot | null, before: Map<string, CellLink>): Map<string, CellLink> {
  const sequence = s?.sequence ?? EMPTY
  const now = oldInputs(sequence, sequence.order ?? [], s?.states ?? {})
  return now.size === before.size && [...now].every(([id, l]) => before.get(id) === l) ? before : now
}

/** Copies of a notebook share cell ids, so a time belongs to a cell of one session. */
export const startKey = (sessionId: string, cellId: string): string => `${sessionId}\n${cellId}`

function startTimes(next: DisciplineSnapshot | null, started: Record<string, number>): Record<string, number> {
  if (!next) return started
  const kept = { ...started }
  let changed = false
  const mine = startKey(next.sessionId, '')
  for (const key of Object.keys(kept)) {
    if (key.startsWith(mine) && next.states[key.slice(mine.length)]?.state !== 'running') {
      delete kept[key]
      changed = true
    }
  }
  for (const [id, st] of Object.entries(next.states)) {
    const key = startKey(next.sessionId, id)
    if (st.state === 'running' && !(key in kept)) {
      kept[key] = Date.now()
      changed = true
    }
  }
  return changed ? kept : started
}

export const useDisciplineStore = create<DisciplineStore>((set) => ({
  snapshot: null,
  old: new Map(),
  started: {},
  tabs: {},
  setSnapshot: (next) =>
    set((s) => {
      if (!next || !s.snapshot) return { snapshot: next, old: findOld(next, s.old), started: startTimes(next, s.started) }
      // Keep unchanged cell states, so only cells that changed render again
      const old = s.snapshot.states
      const states = Object.fromEntries(
        Object.entries(next.states).map(([id, st]) => [id, equal(old[id], st) ? old[id] : st])
      )
      const sequence = equal(s.snapshot.sequence, next.sequence) ? s.snapshot.sequence : next.sequence
      const snapshot = { ...next, states, sequence }
      return { snapshot, old: findOld(snapshot, s.old), started: startTimes(snapshot, s.started) }
    })
}))

export function useCellDiscipline(cellId: string): CellDisciplineState | undefined {
  return useDisciplineStore((s) => s.snapshot?.states[cellId])
}
