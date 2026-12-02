import type { CellLink, NameUse, Sequence } from '@shared/discipline'
import type { NameFacts } from './code-analyzer'

/** The worst news about any shared name is the news about the link. */
const RANK = { ran: 0, planned: 1, other: 2, old: 3 }

export interface TreeCell {
  id: string
  /** Null when the cell is empty or not Python. */
  names: NameFacts | null
  /** Its latest run in this kernel life. */
  run: { order: number; names: NameFacts | null; done: boolean; fedBySelf?: string[] } | null
}

/** Runs of cells that are no longer in the notebook. */
export interface GoneRun {
  id: string
  order: number
  names: NameFacts | null
}

/**
 * Which cell feeds which. The nearest cell above that writes a name provides it.
 * A write inside a branch, or a change in place, builds on an earlier provider,
 * so the search goes on until a certain write.
 */
export function buildSequence(cells: TreeCell[], gone: GoneRun[] = [], wrote: ReadonlyMap<string, { changes: number; last: number }> = new Map()): Sequence {
  const links = new Map<string, CellLink>()
  const missing: Sequence['missing'] = Object.create(null)
  // For each name, the cells so far that provide it, nearest last
  const above = new Map<string, Array<{ cell: TreeCell; certain: boolean }>>()
  let hiddenWrites = false

  const place = new Map(cells.map((c, i) => [c.id, i]))
  /**
   * What a cell changes in place, with drawings it draws on and their other parts. A drawing is
   * found where the name was last bound above (or in the cell itself): fig, ax = plt.subplots()
   * there makes drawing on ax a change to that fig, and to no other figure that reused the name.
   */
  // Names that are part of some drawing: a method call on any other name changes nothing
  const drawingNames = new Set([...cells.flatMap((c) => [c.names, c.run?.names]), ...gone.map((g) => g.names)].flatMap((f) => f?.figures?.flat() ?? []))
  const changes = (n: NameFacts | null, at: number | undefined): string[] => {
    const partsOf = (name: string): string[] => {
      if (!drawingNames.has(name)) return []
      const own = n?.figures?.find((g) => g.includes(name))
      if (own) return own
      if (n?.writes.includes(name) || at === undefined) return []
      for (let i = at - 1; i >= 0; i--) {
        const facts = cells[i].names
        if (!facts?.writes.includes(name)) continue
        return facts.figures?.find((g) => g.includes(name)) ?? []
      }
      return []
    }
    const out = [...(n?.mutations ?? [])]
    for (const name of [...(n?.mutations ?? []), ...(n?.draws ?? [])]) {
      const parts = partsOf(name)
      if (parts.length) out.push(name, ...parts)
    }
    return out
  }

  // For each name, the runs that wrote it, latest first
  const writers = new Map<string, Array<{ id: string; order: number }>>()
  for (const r of [...cells.filter((c) => c.run).map((c) => ({ id: c.id, order: c.run!.order, names: c.run!.names })), ...gone]) {
    for (const name of new Set([...(r.names?.writes ?? []), ...(r.names?.maybeWrites ?? []), ...changes(r.names, place.get(r.id))])) {
      ;(writers.get(name) ?? writers.set(name, []).get(name)!).push(r)
    }
  }
  for (const list of writers.values()) list.sort((a, b) => b.order - a.order)

  const statusOf = (from: TreeCell, to: TreeCell, name: string): Pick<CellLink, 'status' | 'actual'> => {
    if (!to.run || !from.run) return { status: 'planned' }
    if (from.run.order > to.run.order) return { status: 'old' }
    // Who wrote the name last, before the cell that used it ran?
    const last = writers.get(name)?.find((r) => r.id !== to.id && r.order < to.run!.order)
    if (last && last.id !== from.id) {
      const direct = above.get(name)?.some((p) => p.cell.id === last.id)
      // Several providers in order are expected when the nearest one builds on the rest
      return direct && last.order < from.run.order ? { status: 'ran' } : { status: 'other', actual: last.id }
    }
    return { status: 'ran' }
  }

  /**
   * A function reads its globals when it is called, so whoever calls it depends on
   * them, as they stand above the call, and the cell that only defines it does not.
   */
  const throughFunctions = (to: TreeCell, definer: TreeCell, via: string, used: string, seen: Set<string>): void => {
    const visit = `${definer.id}\n${used}`
    if (seen.has(visit)) return
    seen.add(visit)
    // Only the function that is used reads its globals; others in the same cell are not called
    const fns = definer.names?.functions
    const globals = fns ? (fns[used] ?? []) : (definer.names?.deferred ?? [])
    for (const name of globals) {
      const from = above.get(name)?.at(-1)?.cell
      if (!from && !hiddenWrites) {
        // Called before the cell that makes the name: from the top, the call fails there
        const below = cells.slice(place.get(to.id)! + 1).find((c) => c.names?.writes.includes(name))
        if (below && !missing[to.id]?.some((m) => m.name === name)) (missing[to.id] ??= []).push({ name, definedBelow: below.id })
      }
      if (!from || from.id === to.id) continue
      const key = `${from.id}\n${to.id}`
      const link = links.get(key)
      const how = statusOf(from, to, name)
      if (!link) links.set(key, { from: from.id, to: to.id, names: [name], certain: true, via, ...how })
      else {
        if (!link.names.includes(name)) link.names.push(name)
        link.certain = true
        if (RANK[how.status] > RANK[link.status]) Object.assign(link, { actual: undefined }, how)
      }
      throughFunctions(to, from, via, name, seen)
    }
  }

  for (const to of cells) {
    const n = to.names
    if (!n) continue
    // A star import or exec here may make what this very cell reads
    if (n.opaque.length) hiddenWrites = true
    for (const name of [...n.reads, ...n.maybeReads]) {
      const chain = above.get(name)
      if (!chain?.length) {
        // A name it makes itself on a branch is its own, not missing
        if (n.reads.includes(name) && !n.builtins.includes(name) && !n.maybeWrites.includes(name) && !hiddenWrites) {
          const below = cells.slice(place.get(to.id)! + 1).find((c) => c.names && (c.names.writes.includes(name) || c.names.maybeWrites.includes(name)))
          ;(missing[to.id] ??= []).push({ name, definedBelow: below?.id ?? null })
        }
        continue
      }
      for (let i = chain.length - 1; i >= 0; i--) {
        const from = chain[i].cell
        const nearest = i === chain.length - 1
        // Only the nearest provider hands over the value; earlier ones show order
        const how = nearest || !to.run || !from.run ? statusOf(from, to, name) : { status: from.run.order < to.run.order ? ('ran' as const) : ('old' as const) }
        const key = `${from.id}\n${to.id}`
        const certain = n.reads.includes(name)
        // Read on a branch or in a loop as the cell runs, not only inside a function it defines
        const branch = !certain && !(n.deferred ?? []).includes(name)
        const link = links.get(key)
        if (link) {
          link.names.push(name)
          link.certain ||= certain
          if (branch) link.branch = true
          // The worst news about any shared name is the news about the link
          if (RANK[how.status] > RANK[link.status]) Object.assign(link, { actual: undefined }, how)
        } else links.set(key, { from: from.id, to: to.id, names: [name], certain, ...(branch ? { branch } : {}), ...how })
        if (chain[i].certain) break
      }
      if (n.reads.includes(name)) throughFunctions(to, chain.at(-1)!.cell, chain.at(-1)!.cell.id, name, new Set([`${to.id}\n`]))
    }
    for (const name of new Set([...n.writes, ...n.maybeWrites, ...changes(n, place.get(to.id))])) {
      const certain = n.writes.includes(name)
      if (certain && !n.reads.includes(name)) above.set(name, [])
      ;(above.get(name) ?? above.set(name, []).get(name)!).push({ cell: to, certain })
    }
    // After `del x`, nothing above hands x on
    for (const name of n.deletes ?? []) above.set(name, [])
  }
  return {
    order: cells.map((c) => c.id),
    names: nameUses(cells, wrote),
    modules: Object.fromEntries(cells.filter((c) => c.names?.modules?.length).map((c) => [c.id, c.names!.modules!])),
    cells: Object.fromEntries(
      cells.filter((c) => c.names?.role).map((c) => {
        const imports = c.names!.imports ?? []
        const makes = [...new Set([...c.names!.writes, ...c.names!.maybeWrites, ...c.names!.mutations])].filter((n) => !imports.includes(n))
        return [c.id, { role: c.names!.role!, imports, makes }]
      })
    ),
    links: [...links.values()].map(({ actual, ...l }) => (actual === undefined ? l : { ...l, actual })),
    missing,
    opaque: cells.filter((c) => c.names?.opaque.length).map((c) => c.id)
  }
}

function nameUses(cells: TreeCell[], wrote: ReadonlyMap<string, { changes: number; last: number }>): Record<string, NameUse> {
  // A name can be called __proto__, so no inherited keys
  const out: Record<string, NameUse> = Object.create(null)
  const use = (name: string): NameUse => (out[name] ??= { writers: [], readers: [], changes: wrote.get(name)?.changes ?? 0, last: wrote.get(name)?.last ?? 0 })
  for (const c of cells) {
    if (!c.names) continue
    for (const n of new Set([...c.names.writes, ...c.names.maybeWrites, ...c.names.mutations])) use(n).writers.push(c.id)
    for (const n of new Set([...c.names.reads, ...c.names.maybeReads])) if (!c.names.builtins.includes(n)) use(n).readers.push(c.id)
  }
  for (const name of wrote.keys()) use(name)
  return { ...out }
}
