import type { CellState, HeldName, KernelNote, KernelView } from '@shared/discipline'
import type { TreeCell } from './notebook-tree'

/** Names a cell binds. A change in place makes no name: from the top it would fail without a binder */
const made = (c: TreeCell): Set<string> => new Set([...(c.names?.writes ?? []), ...(c.names?.maybeWrites ?? []), ...(c.names?.imports ?? [])].filter((n) => !c.names?.deletes?.includes(n)))
const ranMade = (c: TreeCell, name: string): boolean => {
  const n = c.run?.names
  return !n || n.opaque.length > 0 || n.writes.includes(name) || n.maybeWrites.includes(name) || !!n.imports?.includes(name)
}

/**
 * What the kernel holds, as its own reports say, set against what the notebook's code
 * says now. Only reads the code is sure of count, and nothing is said past a cell
 * whose writes cannot be read (a star import, exec) or in another language.
 */
export function kernelView(
  cells: TreeCell[],
  states: Record<string, CellState>,
  held: ReadonlyMap<string, HeldName>,
  watching: boolean | null,
  /** Names the kernel says a run deleted, and that run. */
  deleted: ReadonlyMap<string, HeldName> = new Map()
): KernelView {
  const notes: Record<string, KernelNote[]> = {}
  const note = (id: string, n: KernelNote): void => void (notes[id] ??= []).push(n)
  const byId = new Map(cells.map((c) => [c.id, c]))
  const place = new Map(cells.map((c, i) => [c.id, i]))
  const ghosts: KernelView['ghosts'] = []
  // Does the notebook's code, as it reads now, make this name anywhere?
  const makers = new Set(cells.flatMap((c) => [...made(c)]))
  const stillMade = (id: string, name: string): boolean => {
    const c = byId.get(id)
    return !!c && (!c.names || c.names.opaque.length > 0 || made(c).has(name))
  }

  for (const [name, h] of [...held].sort(([a], [b]) => a.localeCompare(b))) {
    const from = byId.get(h.cell)
    // Another cell that makes it means running from the top would make it too
    if (makers.has(name)) continue
    if (!from) {
      ghosts.push({ name, from: h.cell, why: 'deleted' })
      continue
    }
    if (!from.names || from.names.opaque.length) continue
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
    // A star import or exec here may make what this very cell reads
    if (c.names.opaque.length) unreadable = true
    const ran = c.run?.done ? c.run.order : null
    for (const name of c.names.reads) {
      if (c.names.builtins.includes(name)) continue
      const p = provider.get(name)
      const h = held.get(name)
      // Changed after this cell ran, by a cell above other than the one the code names
      // (a cell below changing it later does not make what this one showed wrong,
      // and neither does one above a cell that binds it again before this one)
      const shadowed = !!p && byId.get(p)!.names!.writes.includes(name) && place.get(p)! > (place.get(h?.cell ?? '') ?? Infinity)
      if (h && ran !== null && h.cell !== c.id && h.cell !== p && h.order > ran && (place.get(h.cell) ?? Infinity) < place.get(c.id)! && !shadowed) {
        note(c.id, { kind: 'old_value', name, from: h.cell, why: 'later', level: 'warning' })
        continue
      }
      if (!p) {
        if (unreadable) continue
        // Made on some branch of this very cell (if and else, try and except, a loop) it may well exist by then
        const ownBranch = c.names.maybeWrites.includes(name)
        // It made the name itself when it ran; a cell below binding it again later changes nothing here
        if (ownBranch && (h?.cell === c.id || c.run?.done)) continue
        if (h) note(c.id, { kind: 'undefined', name, from: h.cell, why: 'held', level: 'warning' })
        else if (watching) note(c.id, { kind: 'undefined', name, why: 'nowhere', level: ownBranch ? 'warning' : 'error' })
        continue
      }
      const maker = byId.get(p)!
      if (!h) {
        // The cell above that makes it ran, yet the kernel lacks it: deleted since (del, %reset), or a branch not taken.
        // Not when this cell or one below deleted it (a clean-up at the end), nor when the maker never made it in the code that ran
        const by = deleted.get(name)
        const cleanedUp = by !== undefined && (place.get(by.cell) ?? -1) >= place.get(c.id)!
        if (watching && maker.run?.done && states[p] !== 'error' && ranMade(maker, name) && !cleanedUp) note(c.id, { kind: 'undefined', name, from: p, why: 'gone', level: 'warning' })
        continue
      }
      if (h.cell === c.id) {
        // After a run that went as it should, the kernel's value is this cell's own. That matters
        // once the code is changed, or the run failed: the next run would start from its own result
        if (states[c.id] === 'stale' || states[c.id] === 'error') note(c.id, { kind: 'old_value', name, from: c.id, why: 'self', level: 'warning' })
        // x = x + 1, run again: this run already started from its own result
        else if (c.run?.fedBySelf?.includes(name)) note(c.id, { kind: 'old_value', name, from: c.id, why: 'rerun', level: 'warning' })
      } else if (h.cell !== p) {
        if (legit(name, h, maker, c)) continue
        // A cell that ran as it should is right as it stands; only its next run would read the other value.
        // Unless the value came from a cell that no longer makes it: then nothing would make it again
        const level = states[c.id] === 'fresh' && stillMade(h.cell, name) ? 'info' : 'warning'
        note(c.id, { kind: 'old_value', name, from: h.cell, why: 'other', level })
      } else if (states[p] === 'stale') note(c.id, { kind: 'old_value', name, from: p, why: 'older', level: 'warning' })
      else if (states[p] === 'error') note(c.id, { kind: 'old_value', name, from: p, why: 'failed', level: 'warning' })
      // The maker's last run started from its own result (x = x + 1, twice): what it handed on compounds
      else if (maker.run?.fedBySelf?.includes(name)) note(c.id, { kind: 'old_value', name, from: p, why: 'compounded', level: 'warning' })
    }
    // Only a cell that binds a name provides it: a change in place is not reported by the kernel, and keeps its maker
    for (const name of [...c.names.writes, ...c.names.maybeWrites, ...(c.names.imports ?? [])]) provider.set(name, c.id)
    for (const name of c.names.deletes ?? []) provider.delete(name)
  }
  return { watching, held: Object.fromEntries(held), notes, ghosts }

  /**
   * The kernel's value is not from the nearest maker, as it should be:
   * that maker only makes it on a branch, and ran after the value was made (the branch was not taken);
   * or the value came from a cell between the two, in its latest run, after the maker ran (a function it called set a global).
   */
  function legit(name: string, h: HeldName, maker: TreeCell, reader: TreeCell): boolean {
    const at = place.get(h.cell)
    const makerRan = maker.run?.done ? maker.run.order : null
    if (makerRan === null) return false
    // ...and only while the value's own maker is as it ran and still makes it
    if (maker.names?.maybeWrites.includes(name) && !maker.names.writes.includes(name) && at !== undefined && at < place.get(maker.id)! && makerRan > h.order) return states[h.cell] === 'fresh' && stillMade(h.cell, name)
    const between = byId.get(h.cell)
    return at !== undefined && at > place.get(maker.id)! && at < place.get(reader.id)! && between?.run?.order === h.order && states[h.cell] === 'fresh' && h.order > makerRan
  }
}
