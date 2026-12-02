import type { CellState, HeldName, KernelNote, KernelView } from '@shared/discipline'
import type { TreeCell } from './notebook-tree'

const made = (c: TreeCell): Set<string> => new Set([...(c.names?.writes ?? []), ...(c.names?.maybeWrites ?? []), ...(c.names?.mutations ?? []), ...(c.names?.imports ?? [])])

/**
 * What the kernel holds, as its own reports say, set against what the notebook's code
 * says now. Only reads the code is sure of count, and nothing is said past a cell
 * whose writes cannot be read (a star import, exec) or in another language.
 */
export function kernelView(cells: TreeCell[], states: Record<string, CellState>, held: ReadonlyMap<string, HeldName>, watching: boolean | null): KernelView {
  const notes: Record<string, KernelNote[]> = {}
  const note = (id: string, n: KernelNote): void => void (notes[id] ??= []).push(n)
  const byId = new Map(cells.map((c) => [c.id, c]))
  const ghosts: KernelView['ghosts'] = []

  for (const [name, h] of [...held].sort(([a], [b]) => a.localeCompare(b))) {
    const from = byId.get(h.cell)
    if (!from) {
      ghosts.push({ name, from: h.cell, why: 'deleted' })
      continue
    }
    if (!from.names || from.names.opaque.length || made(from).has(name)) continue
    ghosts.push({ name, from: h.cell, why: 'edited' })
    note(from.id, { kind: 'ghost', name, why: 'edited', level: 'warning' })
  }

  // For each name, the nearest cell above that makes it
  const provider = new Map<string, string>()
  let unreadable = false
  for (const c of cells) {
    if (!c.names) {
      unreadable = true
      continue
    }
    for (const name of c.names.reads) {
      if (c.names.builtins.includes(name)) continue
      const p = provider.get(name)
      const h = held.get(name)
      if (!p) {
        if (unreadable) continue
        if (h) note(c.id, { kind: 'undefined', name, from: h.cell, why: 'held', level: 'warning' })
        // Made on some branch of this very cell (if and else, try and except, a loop) it may well exist by then
        else if (watching) note(c.id, { kind: 'undefined', name, why: 'nowhere', level: c.names.maybeWrites.includes(name) ? 'warning' : 'error' })
        continue
      }
      if (!h) continue
      if (h.cell === c.id) {
        // After a run that went as it should, the kernel's value is this cell's own. That matters
        // once the code is changed: the next run would start from its own result
        if (states[c.id] === 'stale') note(c.id, { kind: 'old_value', name, from: c.id, why: 'self', level: 'warning' })
      } else if (h.cell !== p) {
        // A cell that ran as it should is right as it stands; only its next run would read the other value
        note(c.id, { kind: 'old_value', name, from: h.cell, why: 'other', level: states[c.id] === 'fresh' ? 'info' : 'warning' })
      }
      else if (states[p] === 'stale') note(c.id, { kind: 'old_value', name, from: p, why: 'older', level: 'warning' })
    }
    // Only a cell that binds a name provides it: a change in place is not reported by the kernel, and keeps its maker
    for (const name of [...c.names.writes, ...c.names.maybeWrites, ...(c.names.imports ?? [])]) provider.set(name, c.id)
    if (c.names.opaque.length) unreadable = true
  }
  return { watching, held: Object.fromEntries(held), notes, ghosts }
}
