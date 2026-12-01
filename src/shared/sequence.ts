import type { CellLink, CellState, Sequence } from './discipline'

type States = Record<string, { state: CellState } | undefined>

export const EMPTY: Sequence = { links: [], missing: {}, opaque: [] }

const closure = (links: CellLink[], id: string, next: (l: CellLink) => [string, string]): Set<string> => {
  const from = new Map<string, string[]>()
  for (const l of links) {
    const [here, there] = next(l)
    ;(from.get(here) ?? from.set(here, []).get(here)!).push(there)
  }
  const seen = new Set<string>()
  const queue = [id]
  while (queue.length) {
    for (const there of from.get(queue.pop()!) ?? []) {
      if (seen.has(there) || there === id) continue
      seen.add(there)
      queue.push(there)
    }
  }
  return seen
}

/** Everything this cell needs, directly or not. */
export const upstream = (s: Sequence, id: string): Set<string> => closure(s.links, id, (l) => [l.to, l.from])
/** Everything that needs this cell. */
export const downstream = (s: Sequence, id: string): Set<string> => closure(s.links, id, (l) => [l.from, l.to])

/**
 * Cells whose own code is fresh but whose input is not: a provider ran again later,
 * is out of date itself, or the kernel's value came from another cell. Walked in
 * notebook order, so one old cell shows everywhere it reaches.
 */
export function oldInputs(s: Sequence, order: string[], states: States): Map<string, CellLink> {
  const out = new Map<string, CellLink>()
  const into = new Map<string, CellLink[]>()
  for (const l of s.links) if (l.certain) (into.get(l.to) ?? into.set(l.to, []).get(l.to)!).push(l)
  for (const id of order) {
    if (states[id]?.state !== 'fresh') continue
    const bad = into.get(id)?.find((l) => {
      if (l.status === 'old' || l.status === 'other') return true
      const from = states[l.from]?.state
      return from === 'stale' || from === 'error' || out.has(l.from)
    })
    if (bad) out.set(id, bad)
  }
  return out
}

/** What to run, in order, so this cell's result can be believed. */
export function planFor(s: Sequence, order: string[], states: States, id: string): string[] {
  const needed = upstream(s, id)
  const old = oldInputs(s, order, states)
  const rerun = new Set<string>()
  const into = new Map<string, string[]>()
  for (const l of s.links) if (l.certain) (into.get(l.to) ?? into.set(l.to, []).get(l.to)!).push(l.from)
  for (const c of order) {
    if (!needed.has(c) && c !== id) continue
    const state = states[c]?.state
    const own = state !== 'fresh' && state !== 'running' && state !== 'queued'
    if (c === id || own || old.has(c) || into.get(c)?.some((from) => rerun.has(from))) rerun.add(c)
  }
  return order.filter((c) => rerun.has(c))
}

/** This cell and everything that uses it, in order. */
export const rippleFrom = (s: Sequence, order: string[], id: string): string[] => {
  const down = downstream(s, id)
  return order.filter((c) => c === id || down.has(c))
}

export function whyOld(l: CellLink): string {
  const names = l.names.slice(0, 3).join(', ')
  if (l.status === 'old') return `${names} changed: the cell that makes it ran again after this one.`
  if (l.status === 'other') return `${names} came from a different cell in this kernel.`
  return `${names} comes from a cell that is out of date.`
}
