import { isDeepStrictEqual } from 'util'
import type { CellConflict, MergeChoices } from '@shared/history'
import type { CellType } from '@shared/types'
import { text } from './notebook-clean'

export type Choices = MergeChoices

export interface RawCell {
  id: string
  cell_type: CellType
  source: string | string[]
  metadata?: Record<string, unknown>
  attachments?: unknown
  [key: string]: unknown
}

export interface RawNotebook {
  cells: RawCell[]
  metadata?: Record<string, unknown>
  [key: string]: unknown
}

/** Both sides' changes to one text, or null where they meet. */
export type TextMerge = (base: string, ours: string, theirs: string) => Promise<string | null> | string | null

/**
 * Two versions of a notebook that came from one. Cells are matched by id. What only one
 * side did happens; what both did to the same lines is a conflict until it is chosen.
 */
export async function mergeNotebooks(base: RawNotebook, ours: RawNotebook, theirs: RawNotebook, choices: Choices, mergeText: TextMerge): Promise<{ notebook: RawNotebook; conflicts: CellConflict[] }> {
  const [b, o, t] = [base, ours, theirs].map((n) => new Map(n.cells.map((c) => [c.id, c])))
  const conflicts: CellConflict[] = []
  const kept = new Map<string, RawCell>()
  for (const id of new Set([...o.keys(), ...t.keys()])) {
    const cell = await mergeCell(b.get(id), o.get(id), t.get(id), Object.hasOwn(choices, id) ? choices[id] : undefined, mergeText, conflicts)
    if (cell) kept.set(id, cell)
  }
  return {
    notebook: {
      ...ours,
      metadata: mergeFields(base.metadata, ours.metadata, theirs.metadata),
      cells: mergeOrder(base, ours, theirs).flatMap((id) => kept.get(id) ?? [])
    },
    conflicts
  }
}

async function mergeCell(b: RawCell | undefined, o: RawCell | undefined, t: RawCell | undefined, choice: Choices[string] | undefined, mergeText: TextMerge, conflicts: CellConflict[]): Promise<RawCell | null> {
  if (b && !(o && t)) {
    const left = o ?? t
    if (!left || sameText(b, left)) return null
    if (choice?.pick === 'ours') return o ?? null
    if (choice?.pick === 'theirs') return t ?? null
    if (choice) return { ...left, source: choice.pick === 'text' ? choice.text : text(left.source) }
    conflicts.push({ cellId: left.id, cellType: left.cell_type, why: o ? 'deletedThere' : 'deletedHere', base: text(b.source), ours: text(o?.source), theirs: text(t?.source) })
    return left
  }
  if (!o || !t) return (o ?? t)!
  const fields = {
    metadata: mergeFields(b?.metadata, o.metadata, t.metadata),
    attachments: !isDeepStrictEqual(o.attachments, b?.attachments) ? o.attachments : t.attachments
  }
  const put = (from: RawCell, source: string): RawCell => {
    const { attachments: _a, ...rest } = from
    return { ...rest, source, metadata: fields.metadata, ...(fields.attachments === undefined ? {} : { attachments: fields.attachments }) }
  }
  if (sameText(o, t)) return put(o, text(o.source))
  if (b && sameText(o, b)) return put(t, text(t.source))
  if (b && sameText(t, b)) return put(o, text(o.source))
  if (choice) {
    if (choice.pick === 'theirs') return put(t, text(t.source))
    if (choice.pick === 'text') return put(o, choice.text)
    return put(o, choice.pick === 'both' ? `${text(o.source)}\n\n${text(t.source)}` : text(o.source))
  }
  if (b && o.cell_type === t.cell_type) {
    const merged = await mergeText(text(b.source), text(o.source), text(t.source))
    if (merged !== null) return put(o, merged)
  }
  conflicts.push({ cellId: o.id, cellType: o.cell_type, why: 'both', base: text(b?.source), ours: text(o.source), theirs: text(t.source) })
  return put(o, text(o.source))
}

const sameText = (a: RawCell, b: RawCell): boolean => a.cell_type === b.cell_type && text(a.source) === text(b.source)

function mergeFields(b: Record<string, unknown> = {}, o: Record<string, unknown> = {}, t: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(o), ...Object.keys(t)])) {
    const own = (m: Record<string, unknown>): unknown => (Object.hasOwn(m, k) ? m[k] : undefined)
    const value = isDeepStrictEqual(own(o), own(b)) ? own(t) : own(o)
    if (value !== undefined) Object.defineProperty(out, k, { value, enumerable: true, writable: true, configurable: true })
  }
  return out
}

/** The order of the side that moved cells (ours when both did), with the other side's new cells after their neighbours. */
function mergeOrder(base: RawNotebook, ours: RawNotebook, theirs: RawNotebook): string[] {
  const [b, o, t] = [base, ours, theirs].map((n) => n.cells.map((c) => c.id))
  const [inB, inO] = [new Set(b), new Set(o)]
  const oursMoved = !isDeepStrictEqual(b.filter((id) => inO.has(id)), o.filter((id) => inB.has(id)))
  const [lead, rest] = oursMoved ? [o, t] : [t, o]
  // Ours come first where both sides added in one place
  const order = [...lead]
  const known = new Set(order)
  rest.forEach((id, i) => {
    if (known.has(id)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const found = order.indexOf(rest[j])
      if (found >= 0) {
        at = found + 1
        break
      }
    }
    if (oursMoved) while (at < order.length && inO.has(order[at]) && !inB.has(order[at])) at++
    order.splice(at, 0, id)
    known.add(id)
  })
  return order
}

/** Three-way merge of lines, for text in memory. */
export const mergeLines: TextMerge = (base, ours, theirs) => {
  const b = base.split('\n')
  const o = matches(b, ours.split('\n'))
  const t = matches(b, theirs.split('\n'))
  const out: string[] = []
  let [i, j, k] = [0, 0, 0]
  while (true) {
    // The next line of the base that both sides still have
    let n = i
    while (n < b.length && (o.to[n] < 0 || t.to[n] < 0)) n++
    const [oEnd, tEnd] = n < b.length ? [o.to[n], t.to[n]] : [o.lines.length, t.lines.length]
    const [bs, os, ts] = [b.slice(i, n), o.lines.slice(j, oEnd), t.lines.slice(k, tEnd)]
    if (isDeepStrictEqual(os, ts) || isDeepStrictEqual(ts, bs)) out.push(...os)
    else if (isDeepStrictEqual(os, bs)) out.push(...ts)
    else return null
    if (n >= b.length) return out.join('\n')
    out.push(b[n])
    ;[i, j, k] = [n + 1, oEnd + 1, tEnd + 1]
  }
}

const MAX_LINES = 3000

/** Where each base line is in the other text, by longest common subsequence. */
function matches(b: string[], lines: string[]): { lines: string[]; to: Int32Array } {
  const to = new Int32Array(b.length).fill(-1)
  let start = 0
  while (start < b.length && start < lines.length && b[start] === lines[start]) to[start] = start++
  let end = 0
  while (end < b.length - start && end < lines.length - start && b[b.length - 1 - end] === lines[lines.length - 1 - end]) {
    to[b.length - 1 - end] = lines.length - 1 - end
    end++
  }
  const [n, m] = [b.length - start - end, lines.length - start - end]
  // Too much to compare: the middle counts as replaced, which at worst asks the person
  if (n > 0 && m > 0 && n <= MAX_LINES && m <= MAX_LINES) {
    const w = m + 1
    const len = new Uint16Array((n + 1) * w)
    for (let x = n - 1; x >= 0; x--)
      for (let y = m - 1; y >= 0; y--) len[x * w + y] = b[start + x] === lines[start + y] ? len[(x + 1) * w + y + 1] + 1 : Math.max(len[(x + 1) * w + y], len[x * w + y + 1])
    for (let x = 0, y = 0; x < n && y < m; ) {
      if (b[start + x] === lines[start + y]) to[start + x++] = start + y++
      else if (len[(x + 1) * w + y] >= len[x * w + y + 1]) x++
      else y++
    }
  }
  return { lines, to }
}
