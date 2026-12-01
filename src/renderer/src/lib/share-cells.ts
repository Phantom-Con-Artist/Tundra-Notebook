import type { NotebookCell } from '@shared/types'

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) =>
    Object.hasOwn(b, k) && equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
  )
}

/** IPC copies the whole document; keep old objects so untouched cells skip rendering. */
export function shareCells(prev: NotebookCell[], next: NotebookCell[]): NotebookCell[] {
  const old = new Map(prev.map((c) => [c.id, c]))
  return next.map((cell) => {
    const before = old.get(cell.id)
    return before && equal(before, cell) ? before : cell
  })
}
