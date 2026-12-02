import type { CellLink, CellRole, CellState, Sequence } from './discipline'
import type { CellType } from './types'

/** The part of a cell the picture depends on. */
export interface FlowSource {
  id: string
  type: CellType
  source: string
}

export interface FlowCell {
  id: string
  /** Its place in the notebook, from 1, counting text cells. */
  number: number
  label: string
  role: CellRole
  makes: string[]
}

export interface FlowLink {
  from: string
  to: string
  names: string[]
  status: CellLink['status']
}

/** A stretch of the notebook under one heading, drawn as one. */
export interface Band {
  id: string
  title: string
  cells: FlowCell[]
  /** Cells that share nothing with others. */
  loose: FlowCell[]
  notes: Array<{ id: string; label: string }>
  empty: number
  /** What comes in from bands above. */
  ins: Array<{ band: number; names: string[] }>
}

export interface Flow {
  bands: Band[]
  links: FlowLink[]
  trunk: Array<{ from: number; to: number; names: string[]; status: CellLink['status'] }>
  /** Links left out because all they carry is an import. */
  importLinks: number
}

const RANK = { ran: 0, planned: 1, other: 2, old: 3 }
const worse = (a: CellLink['status'], b: CellLink['status']): CellLink['status'] => (RANK[a] >= RANK[b] ? a : b)
const MOST_IN_BAND = 14
const LEAST_IN_BAND = 4

function labelOf(source: string, makes: string[]): string {
  const first = source.trim().split('\n', 1)[0]
  const comment = /^#(?![!%])\s*(.*\S)/.exec(first)
  if (comment) return comment[1]
  const named = makes.filter((n) => !n.startsWith('_'))
  return named.length ? named.slice(0, 3).join(', ') : first
}

const headingOf = (source: string): string | null => /^#{1,3}\s+(.+)$/m.exec(source.replace(/```[\s\S]*?```/g, ''))?.[1].replace(/[*_`]/g, '').trim() || null

/** The notebook as bands in its own order. What would only clutter is counted, not drawn. */
export function buildFlow(cells: FlowSource[], sequence: Sequence): Flow {
  const does = sequence.cells ?? {}
  const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)
  const drawn = new Set(cells.filter((c) => c.type === 'code' && c.source.trim()).map((c) => c.id))
  const pairs = new Map<string, FlowLink>()
  let importLinks = 0
  const place = new Map(cells.map((c, i) => [c.id, i]))
  for (const l of sequence.links) {
    // Going up means the links are a moment behind a move
    if (l.via || l.from === l.to || place.get(l.from)! >= place.get(l.to)! || !drawn.has(l.from) || !drawn.has(l.to)) continue
    const imports = own(does, l.from)?.imports ?? []
    const names = l.names.filter((n) => !imports.includes(n))
    if (!names.length) {
      importLinks++
      continue
    }
    pairs.set(`${l.from}\n${l.to}`, { from: l.from, to: l.to, names, status: l.status })
  }
  const links = [...pairs.values()].sort((a, b) => place.get(a.from)! - place.get(b.from)! || place.get(a.to)! - place.get(b.to)!)
  const joined = new Set(links.flatMap((l) => [l.from, l.to]))

  const bands: Band[] = []
  const start = (id: string, title: string): Band => ({ id, title, cells: [], loose: [], notes: [], empty: 0, ins: [] })
  let now = start('start', '')
  let order: FlowCell[] = []
  const close = (): void => {
    if (order.length) bands.push(...split(now, order, joined, links))
    order = []
  }
  cells.forEach((c, i) => {
    if (c.type === 'code') {
      const d = own(does, c.id)
      if (!c.source.trim()) now.empty++
      else order.push({ id: c.id, number: i + 1, label: labelOf(c.source, d?.makes ?? []), role: d?.role ?? 'work', makes: d?.makes ?? [] })
      return
    }
    const heading = c.type === 'markdown' ? headingOf(c.source) : null
    if (heading === null) {
      if (c.source.trim()) now.notes.push({ id: c.id, label: c.source.trim().split('\n', 1)[0] })
      return
    }
    // A heading with no code under it yet hands what it holds to the next
    const waiting = order.length ? null : now
    close()
    now = start(c.id, heading)
    if (waiting) {
      now.notes.push(...waiting.notes)
      now.empty += waiting.empty
    }
  })
  close()
  // What follows the last code cell belongs to the last band
  if (bands.length && now.notes.length && !bands.some((b) => b.notes === now.notes)) bands.at(-1)!.notes.push(...now.notes.filter((n) => !bands.some((b) => b.notes.includes(n))))

  const bandOf = new Map(bands.flatMap((b, i) => b.cells.map((c) => [c.id, i] as const)))
  const trunk = new Map<string, Flow['trunk'][number]>()
  for (const l of links) {
    const [from, to] = [bandOf.get(l.from)!, bandOf.get(l.to)!]
    if (from === to) continue
    const key = `${from} ${to}`
    const t = trunk.get(key)
    if (!t) trunk.set(key, { from, to, names: [...l.names], status: l.status })
    else {
      t.names.push(...l.names.filter((n) => !t.names.includes(n)))
      t.status = worse(t.status, l.status)
    }
  }
  for (const t of trunk.values()) bands[t.to].ins.push({ band: t.from, names: t.names })
  for (const b of bands) b.ins.sort((x, y) => x.band - y.band)
  return { bands, links, trunk: [...trunk.values()], importLinks }
}

/** Long stretches part where the fewest values cross. */
function split(band: Band, order: FlowCell[], joined: Set<string>, links: FlowLink[]): Band[] {
  const connected = order.filter((c) => joined.has(c.id))
  const cuts: number[] = []
  const part = (lo: number, hi: number): void => {
    const n = hi - lo
    if (n <= MOST_IN_BAND) return
    const at = new Map(connected.slice(lo, hi).map((c, i) => [c.id, i]))
    // Values crossing before each place, counted once for each maker
    const crossing = new Float64Array(n + 1)
    const reach = new Map<number, number>()
    for (const l of links) {
      const [a, b] = [at.get(l.from), at.get(l.to)]
      if (a !== undefined && b !== undefined) reach.set(a, Math.max(reach.get(a) ?? 0, b))
    }
    for (const [a, b] of reach) for (let i = a + 1; i <= b; i++) crossing[i]++
    let best = LEAST_IN_BAND
    const cost = (i: number): number => crossing[i] + Math.abs(i - n / 2) / n
    for (let i = LEAST_IN_BAND; i <= n - LEAST_IN_BAND; i++) if (cost(i) < cost(best)) best = i
    part(lo, lo + best)
    cuts.push(lo + best)
    part(lo + best, hi)
  }
  part(0, connected.length)
  const starts = cuts.map((i) => connected[i].id)
  const out: Band[] = []
  for (const c of order) {
    if (!out.length || starts.includes(c.id)) out.push({ ...band, id: out.length ? `${band.id}:${c.id}` : band.id, cells: [], loose: [], notes: out.length ? [] : band.notes, empty: out.length ? 0 : band.empty, ins: [] })
    ;(joined.has(c.id) ? out.at(-1)!.cells : out.at(-1)!.loose).push(c)
  }
  if (out.length > 1) {
    for (const b of out) {
      const numbers = [...b.cells, ...b.loose].map((c) => c.number)
      const range = `ells ${Math.min(...numbers)} to ${Math.max(...numbers)}`
      b.title = band.title ? `${band.title}, c${range}` : `C${range}`
    }
  }
  return out
}

/** A lane in the margin for each line between bands, so lines beside each other stay apart. */
export function lanes(trunk: Array<{ from: number; to: number }>, most: number): number[] {
  const out: number[] = []
  const taken: Array<Array<[number, number]>> = Array.from({ length: most }, () => [])
  const order = trunk.map((_, i) => i).sort((a, b) => trunk[a].to - trunk[a].from - (trunk[b].to - trunk[b].from) || trunk[a].from - trunk[b].from)
  for (const i of order) {
    const { from, to } = trunk[i]
    const [lo, hi] = from < to ? [from, to] : [to, from]
    const clash = (l: Array<[number, number]>): number => l.filter(([a, b]) => a < hi && lo < b).length
    // All lanes may be in use somewhere; then the one that is least
    const lane = taken.reduce((best, l, k) => (clash(l) < clash(taken[best]) ? k : best), 0)
    taken[lane].push([lo, hi])
    out[i] = lane
  }
  return out
}

// ---------------------------------------------------------------- Placing the cells of a band

export interface Placed {
  id: string
  x: number
  y: number
  w: number
  h: number
}
export interface Line {
  from: string
  to: string
  names: string[]
  status: CellLink['status']
  d: string
  /** Where it passes between rows, and its middle for a label. */
  through: Array<{ x: number; y: number }>
  mid: { x: number; y: number }
}

export const CARD_H = 50
const ROW_GAP = 34
const COL_GAP = 12
const LANE = 14
const MIN_W = 80
const BEST_W = 136
const MAX_W = 230

interface Item {
  id: string | null
  row: number
  x: number
  w: number
  up: Item[]
  down: Item[]
}

/**
 * Rows from the top, each cell below all it uses. A line that skips rows gets a lane
 * in each, so it never runs over a card. Same input, same picture.
 */
export function layoutBand(cells: FlowCell[], links: Array<Pick<FlowLink, 'from' | 'to' | 'names' | 'status'>>, width: number): { nodes: Placed[]; edges: Line[]; height: number } {
  if (!cells.length) return { nodes: [], edges: [], height: 0 }
  const ids = new Map(cells.map((c, i) => [c.id, i]))
  const pairs = new Map<string, (typeof links)[number]>()
  for (const l of links) if (l.from !== l.to && ids.has(l.from) && ids.has(l.to) && ids.get(l.from)! < ids.get(l.to)!) pairs.set(`${l.from}\n${l.to}`, l)
  const edges = [...pairs.values()]

  // As high as what it uses allows; a source with no inputs sits just above its first user
  const rank = cells.map(() => 0)
  for (let i = 0; i < cells.length; i++) for (const e of edges) if (e.to === cells[i].id) rank[i] = Math.max(rank[i], rank[ids.get(e.from)!] + 1)
  for (let i = cells.length - 1; i >= 0; i--) {
    if (edges.some((e) => e.to === cells[i].id)) continue
    const users = edges.filter((e) => e.from === cells[i].id).map((e) => rank[ids.get(e.to)!])
    if (users.length) rank[i] = Math.max(0, Math.min(...users) - 1)
  }

  // As many side by side as leaves each readable
  let columns = Math.max(1, Math.floor((width + COL_GAP) / (BEST_W + COL_GAP)))
  for (; ; columns--) {
    const r = place(cells, edges, ids, rank, columns, width)
    if (r || columns === 1) return r ?? place(cells, edges, ids, rank, 1, width, true)!
  }
}

function place(cells: FlowCell[], edges: Array<Pick<FlowLink, 'from' | 'to' | 'names' | 'status'>>, ids: Map<string, number>, rank: number[], columns: number, width: number, force = false): { nodes: Placed[]; edges: Line[]; height: number } | null {
  // A rank wider than that wraps into several rows
  const rows: Item[][] = []
  const items: Item[] = []
  for (let r = 0; r <= Math.max(...rank); r++) {
    const here = cells.map((_, i) => i).filter((i) => rank[i] === r)
    for (let k = 0; k < here.length; k += columns) {
      const row: Item[] = []
      for (const i of here.slice(k, k + columns)) {
        items[i] = { id: cells[i].id, row: rows.length, x: 0, w: 0, up: [], down: [] }
        row.push(items[i])
      }
      rows.push(row)
    }
  }
  const paths = edges.map((e) => {
    const [a, b] = [items[ids.get(e.from)!], items[ids.get(e.to)!]]
    const chain = [a]
    for (let r = a.row + 1; r < b.row; r++) {
      const lane: Item = { id: null, row: r, x: 0, w: LANE, up: [], down: [] }
      rows[r].push(lane)
      chain.push(lane)
    }
    chain.push(b)
    for (let i = 1; i < chain.length; i++) {
      chain[i - 1].down.push(chain[i])
      chain[i].up.push(chain[i - 1])
    }
    return { e, chain }
  })

  const order = (row: Item[], near: (x: Item) => Item[]): void => {
    const at = new Map<Item, number>()
    for (const r of rows) r.forEach((x, i) => at.set(x, r.length > 1 ? i / (r.length - 1) : 0.5))
    const want = new Map(row.map((x, i) => [x, near(x).length ? near(x).reduce((s, n) => s + at.get(n)!, 0) / near(x).length : row.length > 1 ? i / (row.length - 1) : 0.5]))
    row.map((x, i) => ({ x, i })).sort((a, b) => want.get(a.x)! - want.get(b.x)! || a.i - b.i).forEach(({ x }, i) => (row[i] = x))
  }
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let r = 1; r < rows.length; r++) order(rows[r], (x) => x.up)
    for (let r = rows.length - 2; r >= 0; r--) order(rows[r], (x) => x.down)
  }

  const room = (row: Item[], laneW: number): number => {
    const real = row.filter((x) => x.id).length
    return real ? (width - (row.length - real) * laneW - (row.length - 1) * COL_GAP) / real : Infinity
  }
  let laneW = LANE
  let gap = COL_GAP
  let w = Math.min(MAX_W, ...rows.map((r) => room(r, LANE)))
  if (w < (columns === 1 ? MIN_W : 104)) {
    if (!force) return null
    // Very many lines: lanes narrow before cards do
    const most = Math.max(...rows.map((r) => r.filter((x) => !x.id).length))
    gap = Math.min(COL_GAP, Math.max(1, (width - MIN_W) / (2 * (most + 1))))
    laneW = gap
    w = Math.max(MIN_W, Math.min(MAX_W, ...rows.map((r) => (width - r.filter((x) => !x.id).length * laneW - (r.length - 1) * gap) / Math.max(1, r.filter((x) => x.id).length))))
  }
  for (const row of rows) for (const x of row) x.w = x.id ? w : laneW

  const centre = (x: Item): number => x.x + x.w / 2
  /** Left to right without overlaps, each as near as it can be to where it wants to be. */
  const settle = (row: Item[], want: number[]): void => {
    const pos = row.map((x, i) => want[i] - x.w / 2)
    for (let i = 1; i < row.length; i++) pos[i] = Math.max(pos[i], pos[i - 1] + row[i - 1].w + gap)
    const over = pos[row.length - 1] + row[row.length - 1].w - width
    if (over > 0) pos[row.length - 1] -= over
    for (let i = row.length - 2; i >= 0; i--) pos[i] = Math.min(pos[i], pos[i + 1] - row[i].w - gap)
    if (pos[0] < 0) {
      pos[0] = 0
      for (let i = 1; i < row.length; i++) pos[i] = Math.max(pos[i], pos[i - 1] + row[i - 1].w + gap)
    }
    row.forEach((x, i) => (x.x = pos[i]))
  }
  for (const row of rows) {
    const total = row.reduce((s, x) => s + x.w, 0) + gap * (row.length - 1)
    let at = (width - total) / 2
    settle(row, row.map((x) => { const c = at + x.w / 2; at += x.w + gap; return c }))
  }
  const mean = (near: Item[], x: Item): number => (near.length ? near.reduce((s, n) => s + centre(n), 0) / near.length : centre(x))
  for (let k = 0; k < 6; k++) {
    for (let r = 1; r < rows.length; r++) settle(rows[r], rows[r].map((x) => mean(x.up, x)))
    for (let r = rows.length - 2; r >= 0; r--) settle(rows[r], rows[r].map((x) => mean(x.down, x)))
  }

  // The whole sits in the middle
  const all = rows.flat()
  const left = Math.min(...all.map((x) => x.x))
  const shift = Math.max(-left, (width - Math.max(...all.map((x) => x.x + x.w)) - left) / 2)
  for (const x of all) x.x += shift

  const top = (r: number): number => r * (CARD_H + ROW_GAP)
  const height = rows.length * CARD_H + (rows.length - 1) * ROW_GAP
  const nodes = cells.map((c, i) => ({ id: c.id, x: items[i].x, y: top(items[i].row), w: items[i].w, h: CARD_H }))
  /** Lines that leave or reach one card do so side by side. */
  const spread = (card: Item, next: Item, side: 'up' | 'down'): number => {
    const near = [...card[side]].sort((a, b) => centre(a) - centre(b))
    const step = Math.min(14, (card.w * 0.6) / Math.max(1, near.length))
    return centre(card) + (near.indexOf(next) - (near.length - 1) / 2) * step
  }
  const lines = paths.map(({ e, chain }): Line => {
    const [a, b] = [chain[0], chain[chain.length - 1]]
    const points: Array<{ x: number; y: number }> = [{ x: spread(a, chain[1], 'down'), y: top(a.row) + CARD_H }]
    const through: Line['through'] = []
    let d = `M${fix(points[0].x)} ${points[0].y}`
    const curve = (x: number, y: number): void => {
      const p = points[points.length - 1]
      const bend = (y - p.y) / 2
      d += `C${fix(p.x)} ${fix(p.y + bend)} ${fix(x)} ${fix(y - bend)} ${fix(x)} ${fix(y)}`
      points.push({ x, y })
    }
    for (const lane of chain.slice(1, -1)) {
      const x = centre(lane)
      curve(x, top(lane.row))
      d += `V${top(lane.row) + CARD_H}`
      points.push({ x, y: top(lane.row) + CARD_H })
      through.push({ x, y: top(lane.row) + CARD_H / 2 })
    }
    curve(spread(b, chain[chain.length - 2], 'up'), top(b.row))
    const [p, q] = [points[0], points[1]]
    return { from: e.from, to: e.to, names: e.names, status: e.status, d, through, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } }
  })
  return { nodes, edges: lines, height }
}

const fix = (n: number): number => Math.round(n * 10) / 10

// ------------------------------------------------------------------ In words, for agents

export const ROLE_NAMES: Record<CellRole, string> = { load: 'Loads', save: 'Saves', define: 'Defines', model: 'Model', show: 'Shows', work: 'Works', check: 'Checks', setup: 'Sets up' }
type States = Record<string, { state: CellState | 'old input' | (string & {}) } | undefined>

const titleOf = (flow: Flow, i: number): string => flow.bands[i].title || (flow.bands.length === 1 ? 'Notebook' : 'Start')
const stateWord = (states: States, id: string): string => (states[id]?.state ?? 'not_run').replace('_', ' ')
const everyCell = (flow: Flow): Map<string, FlowCell> => new Map(flow.bands.flatMap((b) => [...b.cells, ...b.loose].map((c) => [c.id, c] as const)))

/** A cell with all it needs and feeds. */
export function around(flow: Flow, id: string): Set<string> {
  const reach = (next: (l: FlowLink) => [string, string]): Set<string> => {
    const seen = new Set([id])
    const queue = [id]
    while (queue.length) {
      const at = queue.pop()!
      for (const l of flow.links) {
        const [here, there] = next(l)
        if (here === at && !seen.has(there)) {
          seen.add(there)
          queue.push(there)
        }
      }
    }
    return seen
  }
  return new Set([...reach((l) => [l.to, l.from]), ...reach((l) => [l.from, l.to])])
}

/** What the picture shows, exactly. With `only`, just those cells. */
export function flowOutline(flow: Flow, states: States, only: Set<string>): string {
  const cells = everyCell(flow)
  const shown = (c: FlowCell): boolean => !only.size || only.has(c.id)
  const out: string[] = []
  flow.bands.forEach((b, i) => {
    const here = b.cells.filter(shown)
    const loose = b.loose.filter(shown)
    if (!here.length && !loose.length) return
    out.push(`## ${titleOf(flow, i)}`)
    for (const c of here) {
      const into = flow.links.filter((l) => l.to === c.id)
      const from = flow.links.filter((l) => l.from === c.id)
      const takes = into.map((l) => `${l.names.join(', ')} from cell ${cells.get(l.from)?.number}${l.status === 'old' ? ', which ran again later' : l.status === 'other' ? ', but the kernel has it from another cell' : l.status === 'planned' ? ', not run in that order yet' : ''}`)
      out.push(
        `cell ${c.number} (${ROLE_NAMES[c.role]}, ${stateWord(states, c.id)}): ${c.label}` +
          (takes.length ? ` | takes ${takes.join('; ')}` : '') +
          (c.makes.length ? ` | makes ${c.makes.join(', ')}` : '') +
          (from.length ? ` | feeds ${from.map((l) => `cell ${cells.get(l.to)?.number}`).join(', ')}` : '')
      )
    }
    if (loose.length) out.push(`On their own: ${loose.map((c) => `cell ${c.number} (${ROLE_NAMES[c.role]}, ${stateWord(states, c.id)}): ${c.label}`).join('; ')}`)
    if (!only.size && (b.notes.length || b.empty)) out.push([b.notes.length ? `${b.notes.length} text ${b.notes.length === 1 ? 'cell' : 'cells'}` : '', b.empty ? `${b.empty} empty` : ''].filter(Boolean).join(', '))
    out.push('')
  })
  if (flow.importLinks) out.push(`${flow.importLinks} ${flow.importLinks === 1 ? 'link that only carries imports is' : 'links that only carry imports are'} left out.`)
  return out.join('\n').trim()
}

/** The same as a Mermaid diagram. Labels come from the notebook, so every special character is spelled out. */
export function flowMermaid(flow: Flow, states: States, only: Set<string> = new Set()): string {
  const cells = everyCell(flow)
  const shown = (c: { id: string }): boolean => !only.size || only.has(c.id)
  const CODES: Record<string, string> = { '"': 'quot', '<': 'lt', '>': 'gt', '&': 'amp' }
  const safe = (s: string): string => `"${s.replace(/\s+/g, ' ').slice(0, 60).replace(/[^\p{L}\p{N} .,_+\-]/gu, (c) => `#${CODES[c] ?? c.codePointAt(0)};`)}"`
  const out = ['flowchart TD']
  flow.bands.forEach((b, i) => {
    const here = [...b.cells, ...b.loose].filter(shown)
    if (!here.length) return
    out.push(`  subgraph s${i}[${safe(titleOf(flow, i))}]`)
    for (const c of here) out.push(`    c${c.number}[${safe(`${c.number} ${ROLE_NAMES[c.role]}, ${stateWord(states, c.id)}, ${c.label}`)}]`)
    out.push('  end')
  })
  for (const l of flow.links) {
    const [a, b] = [cells.get(l.from), cells.get(l.to)]
    if (!a || !b || !shown(a) || !shown(b)) continue
    const names = safe(l.names.slice(0, 3).join(', '))
    out.push(l.status === 'ran' ? `  c${a.number} -- ${names} --> c${b.number}` : `  c${a.number} -. ${names} .-> c${b.number}`)
  }
  return out.join('\n')
}
