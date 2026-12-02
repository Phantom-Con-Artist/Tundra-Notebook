/**
 * The person typed into an older copy of a cell (base) while something else changed it (current).
 * Their edit, base to next, is one replaced stretch; put it into current where the same text
 * around it is found once. Null when that cannot be done safely.
 */
export function rebaseEdit(base: string, next: string, current: string): string | null {
  if (current === base) return next
  if (next === base) return current
  let p = 0
  while (p < base.length && p < next.length && base[p] === next[p]) p++
  let q = 0
  while (q < base.length - p && q < next.length - p && base[base.length - 1 - q] === next[next.length - 1 - q]) q++
  const removed = base.slice(p, base.length - q)
  const inserted = next.slice(p, next.length - q)
  // Enough of the text around it to find the place again, and only once: the most context that does
  for (const n of [24, 12, 6, 3]) {
    const before = base.slice(Math.max(0, p - n), p)
    const after = base.slice(base.length - q, base.length - q + n)
    for (const [b, a] of [[before, after], [before, ''], ['', after]]) {
      const anchor = b + removed + a
      if (anchor.length < 3) continue
      const at = current.indexOf(anchor)
      if (at < 0 || current.indexOf(anchor, at + 1) >= 0) continue
      const start = at + b.length
      return current.slice(0, start) + inserted + current.slice(start + removed.length)
    }
  }
  return null
}
