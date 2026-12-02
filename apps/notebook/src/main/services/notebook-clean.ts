import type { CellChange } from '@shared/history'
import type { CellType } from '@shared/types'

export interface CleanCell {
  id: string
  type: CellType
  source: string
}

export const text = (s: unknown): string => (Array.isArray(s) ? s.filter((x) => typeof x === 'string').join('') : typeof s === 'string' ? s : '')

/** The notebook without what running it changes: outputs, counts, times. */
export function cleanNotebook(raw: string): string {
  const nb = JSON.parse(raw) as { cells?: Array<Record<string, unknown>>; metadata?: Record<string, unknown> }
  const without = (o: unknown, keys: string[]): Record<string, unknown> =>
    Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).filter(([k]) => !keys.includes(k)))
  for (const cell of nb.cells ?? []) {
    if (cell.cell_type === 'code') {
      cell.outputs = []
      cell.execution_count = null
    }
    const meta = { ...((cell.metadata ?? {}) as Record<string, unknown>) }
    if (meta.tundra) {
      const kept = without(meta.tundra, ['lastRunAt', 'durationMs', 'run', 'memory', 'lastEditedBy'])
      if (Object.keys(kept).length) meta.tundra = kept
      else delete meta.tundra
    }
    delete meta.execution
    cell.metadata = meta
  }
  if (nb.metadata?.tundra) {
    const tundra = without(nb.metadata.tundra, ['updatedAt', 'kernel', 'notebookId', 'ai'])
    // What this machine has means nothing in someone else's checkout, and would only conflict there
    if (tundra.environment) tundra.environment = without(tundra.environment, ['pythonPath', 'managedEnvDir', 'pythonVersion'])
    nb.metadata = { ...nb.metadata, tundra }
  }
  return JSON.stringify(nb, null, 1) + '\n'
}

export function cellsOf(raw: string): CleanCell[] {
  // An old commit may hold anything under this name
  let nb: { cells?: unknown } | null
  try {
    nb = JSON.parse(raw) as { cells?: unknown } | null
  } catch {
    return []
  }
  const cells = (Array.isArray(nb?.cells) ? nb.cells : []).filter((c): c is Record<string, unknown> => c !== null && typeof c === 'object')
  return cells.map((c, i) => ({
    id: typeof c.id === 'string' ? c.id : `#${i}`,
    type: (['code', 'markdown', 'raw'].includes(c.cell_type as string) ? c.cell_type : 'raw') as CellType,
    source: text(c.source)
  }))
}

/** By id where both sides have it, then by identical text, so old notebooks without ids still line up. */
export function diffCells(before: CleanCell[], after: CleanCell[]): CellChange[] {
  const pairs = new Map<CleanCell, CleanCell>()
  const left = new Set(before)
  for (const b of after) {
    const a = [...left].find((x) => x.id === b.id)
    if (a) {
      pairs.set(b, a)
      left.delete(a)
    }
  }
  for (const b of after) {
    if (pairs.has(b)) continue
    const a = [...left].find((x) => x.type === b.type && x.source === b.source)
    if (a) {
      pairs.set(b, a)
      left.delete(a)
    }
  }
  // A cell moved when it is not part of the longest run of cells still in order
  const order = after.filter((b) => pairs.has(b)).map((b) => before.indexOf(pairs.get(b)!))
  const inOrder = new Set(longestRising(order))
  const changes: CellChange[] = []
  for (const b of after) {
    const a = pairs.get(b)
    const base = { cellId: b.id, cellType: b.type, after: b.source }
    if (!a) changes.push({ kind: 'added', before: '', ...base })
    else if (a.source !== b.source || a.type !== b.type) changes.push({ kind: 'changed', before: a.source, ...base })
    else if (!inOrder.has(before.indexOf(a))) changes.push({ kind: 'moved', before: a.source, ...base })
  }
  for (const a of left) changes.push({ kind: 'removed', cellId: a.id, cellType: a.type, before: a.source, after: '' })
  return changes
}

export function longestRising(xs: number[]): number[] {
  const best: number[] = []
  const prev: number[] = []
  const tails: number[] = []
  xs.forEach((x, i) => {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (xs[tails[mid]] < x) lo = mid + 1
      else hi = mid
    }
    prev[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  })
  for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i]) best.unshift(xs[i])
  return best
}
