import { useLayoutEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { CellLink, CellState } from '@shared/discipline'
import * as act from '@renderer/lib/actions'
import { downstream, EMPTY, planFor, rippleFrom, upstream, whyOld } from '@renderer/lib/sequence'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Ring } from './Ring'

const NO_STATES = {}

export function useSequence() {
  return useDisciplineStore((s) => s.snapshot?.sequence ?? EMPTY)
}
export function useOrder(): string[] {
  return useNotebookStore(useShallow((s) => s.doc?.cells.map((c) => c.id) ?? []))
}

/** Cells whose code is fresh but whose input is not. */
export function useOldInputs(): Map<string, CellLink> {
  return useDisciplineStore((s) => s.old)
}

const jump = (id: string): void => useUiStore.getState().select(id)

/* ------------------------------------------------------- Threads in the margin */

const LANE = { wide: { ring: 60, lane: 79 }, narrow: { ring: 46, lane: 52 } }
const MAX_THREADS = 40

/** For the selected cell: a line from each cell it uses, and to each cell that uses it. */
export function Threads({ sheet }: { sheet: HTMLElement | null }) {
  const id = useUiStore((s) => s.selectedId)
  const sequence = useSequence()
  const links = useMemo(
    () => sequence.links.filter((l) => (l.to === id || l.from === id) && (!l.via || l.status === 'old')).slice(0, MAX_THREADS),
    [sequence, id]
  )
  const [paths, setPaths] = useState<Array<{ key: string; d: string; arrow: string; dot: [number, number]; link: CellLink }>>([])

  useLayoutEffect(() => {
    if (!sheet || !links.length) return setPaths([])
    const draw = (): void => {
      const { ring, lane } = window.matchMedia('(max-width: 760px)').matches ? LANE.narrow : LANE.wide
      const y = (cell: string): number | null => {
        const el = document.getElementById(`cell-${cell}`)
        return el ? el.offsetTop + 22 : null
      }
      setPaths(
        links.flatMap((link) => {
          const a = y(link.from)
          const b = y(link.to)
          if (a === null || b === null) return []
          const turn = Math.min(8, Math.abs(b - a) / 2) * Math.sign(b - a || 1)
          return [{
            key: `${link.from}-${link.to}`,
            d: `M${ring + 3} ${a}H${lane - 6}Q${lane} ${a} ${lane} ${a + turn}V${b - turn}Q${lane} ${b} ${lane - 6} ${b}H${ring + 4}`,
            arrow: `M${ring + 7} ${b - 4}L${ring + 1} ${b}L${ring + 7} ${b + 4}`,
            dot: [ring + 3, a] as [number, number],
            link
          }]
        })
      )
    }
    draw()
    // Outputs and editors change heights as they arrive
    const observer = new ResizeObserver(draw)
    observer.observe(sheet)
    return () => observer.disconnect()
  }, [links, sheet])

  if (!paths.length) return null
  return (
    <svg className="threads" aria-hidden="true">
      {paths.map((p) => (
        <g key={p.key} data-status={p.link.status} data-side={p.link.to === id ? 'uses' : 'used'}>
          <path d={p.d} />
          <path className="thread-arrow" d={p.arrow} />
          <circle cx={p.dot[0]} cy={p.dot[1]} r="2.5" />
        </g>
      ))}
    </svg>
  )
}

/* ------------------------------------------------------------ In words, by cell */

function CellList({ links, side }: { links: CellLink[]; side: 'from' | 'to' }) {
  const order = useOrder()
  // What was read of the code may be a moment older than the cells
  return links.filter((l) => order.includes(l[side])).map((l, i) => {
    const number = order.indexOf(l[side]) + 1
    const note = l.status === 'old' && side === 'from' ? ', which ran again later' : l.status === 'other' ? ', but the kernel has it from another cell' : ''
    return (
      <span key={l[side]}>
        {i > 0 && ', '}
        <button type="button" className="link" onClick={() => jump(l[side])} title={`Go to cell ${number}`}>
          {side === 'from' ? `${l.names.slice(0, 3).join(', ')} from cell ${number}` : `cell ${number}`}
        </button>
        {note}
      </span>
    )
  })
}

export function CellSequence({ id }: { id: string }) {
  const sequence = useSequence()
  const uses = sequence.links.filter((l) => l.to === id && !l.via)
  const used = sequence.links.filter((l) => l.from === id && !l.via)
  const missing = sequence.missing[id] ?? []
  if (!uses.length && !used.length && !missing.length) return null
  return (
    <>
      {uses.length > 0 && <span>Uses <CellList links={uses.slice(0, 5)} side="from" />{uses.length > 5 && ` and ${uses.length - 5} more`}</span>}
      {used.length > 0 && <span>Used by <CellList links={used.slice(0, 6)} side="to" />{used.length > 6 && ` and ${used.length - 6} more`}</span>}
      {missing.map((m) => (
        <Missing key={m.name} id={id} {...m} />
      ))}
    </>
  )
}

function Missing({ id, name, definedBelow }: { id: string; name: string; definedBelow: string | null }) {
  const order = useOrder()
  if (!definedBelow || !order.includes(definedBelow)) return <span className="say-stale">Nothing above defines {name}</span>
  return (
    <span>
      <span className="say-stale">{name} is defined below, in cell {order.indexOf(definedBelow) + 1}</span>{' '}
      <button type="button" className="link" onClick={() => void act.moveAbove(definedBelow, id)}>Move it above</button>
    </span>
  )
}

/* -------------------------------------------------------------------- The panel */

const ROW = 38
const GUTTER = 46

/** The notebook as a sequence: each arc is a value handed from one cell to another. */
const NO_GHOSTS: Array<{ name: string; from: string; why: 'deleted' | 'edited' }> = []

export function SequencePanel() {
  const sequence = useSequence()
  // Only what is shown of a cell, so output that streams in costs nothing here
  const flat = useNotebookStore(useShallow((s) => s.doc?.cells.flatMap((c) => (c.cell_type === 'code' && c.source.trim() ? [c.id, c.source.trim().split('\n', 1)[0]] : [])) ?? []))
  const states = useDisciplineStore((s) => s.snapshot?.states ?? NO_STATES) as Record<string, { state: CellState }>
  const selected = useUiStore((s) => s.selectedId)
  const order = useOrder()
  const old = useOldInputs()
  const ghosts = useDisciplineStore((s) => s.snapshot?.kernel?.ghosts ?? NO_GHOSTS)
  const rows = useMemo(() => Array.from({ length: flat.length / 2 }, (_, i) => ({ id: flat[i * 2], line: flat[i * 2 + 1] })), [flat])
  const at = useMemo(() => new Map(rows.map((c, i) => [c.id, i])), [rows])
  const numbers = useMemo(() => new Map(order.map((id, i) => [id, i + 1])), [order])
  const on = selected !== null && at.has(selected) ? selected : null
  const up = useMemo(() => (on ? upstream(sequence, on) : new Set<string>()), [sequence, on])
  const down = useMemo(() => (on ? downstream(sequence, on) : new Set<string>()), [sequence, on])
  const plan = useMemo(() => (on ? planFor(sequence, order, states, on) : []), [sequence, order, states, on])
  const ripple = useMemo(() => (on ? rippleFrom(sequence, order, on) : []), [sequence, order, on])
  if (!rows.length) return <p className="meta">Code cells appear here, with a line from each cell to the ones that use it.</p>

  const outOfOrder = Object.entries(sequence.missing).filter(([id]) => numbers.has(id))
  const near = (l: CellLink): boolean => l.from === on || l.to === on || ((up.has(l.from) || l.from === on) && (up.has(l.to) || l.to === on)) || ((down.has(l.from) || l.from === on) && down.has(l.to))
  const drawn = sequence.links.filter((l) => !l.via && at.has(l.from) && at.has(l.to)).sort((a, b) => Number(near(a)) - Number(near(b)))
  return (
    <>
      <p className="meta dock-lead">
        {on ? `Cell ${order.indexOf(on) + 1} needs ${up.size} ${up.size === 1 ? 'cell' : 'cells'} and feeds ${down.size}.` : 'Select a code cell to see what it needs and feeds.'}
      </p>
      {on && (
        <div className="dock-acts">
          <button type="button" className="button framed" title="Runs what is out of date above it, in order, then this cell" onClick={() => act.runCells(plan)}>
            {plan.length > 1 ? `Run it with ${plan.length - 1} it needs` : 'Run it'}
          </button>
          <button type="button" className="button" disabled={ripple.length < 2} title="Runs this cell, then every cell that uses it" onClick={() => act.runCells(ripple)}>
            Run it and {ripple.length - 1} after
          </button>
        </div>
      )}
      <div className="arcs" style={{ height: rows.length * ROW }}>
        <svg className="arc-lines" width={GUTTER} height={rows.length * ROW} aria-hidden="true">
          {drawn.map((l) => {
            const a = at.get(l.from)! * ROW + ROW / 2
            const b = at.get(l.to)! * ROW + ROW / 2
            const reach = Math.min(GUTTER - 6, 8 + Math.abs(b - a) / ROW * 6)
            return (
              <path key={`${l.from}-${l.to}`} data-status={l.status} data-near={(on !== null && near(l)) || undefined} data-dim={(on !== null && !near(l)) || undefined}
                d={`M${GUTTER - 2} ${a}C${GUTTER - reach * 1.3} ${a} ${GUTTER - reach * 1.3} ${b} ${GUTTER - 2} ${b}`} />
            )
          })}
        </svg>
        <ol className="arc-rows">
          {rows.map((c) => {
            const role = c.id === on ? 'this' : up.has(c.id) ? 'needed' : down.has(c.id) ? 'fed' : undefined
            const why = old.get(c.id)
            return (
              <li key={c.id}>
                <button type="button" className="arc-row" data-role={role} aria-current={c.id === on || undefined} title={why ? whyOld(why) : undefined} onClick={() => jump(c.id)}>
                  <Ring state={why ? 'stale' : (states[c.id]?.state ?? 'not_run')} />
                  <span className="arc-no">{numbers.get(c.id)}</span>
                  <code className="grow">{c.line}</code>
                  {role && <span className="meta">{role === 'this' ? 'this' : role === 'needed' ? 'needed' : 'fed'}</span>}
                </button>
              </li>
            )
          })}
        </ol>
      </div>
      <p className="meta dock-lead arc-key">Solid: ran in this order. Dashed: from the code, not run yet. Amber: the first cell ran again later.</p>
      {outOfOrder.length > 0 && (
        <section className="dock-section">
          <h3 className="group-name">Out of order</h3>
          <ul className="missing">
            {outOfOrder.flatMap(([id, names]) =>
              names.map((m) => (
                <li key={id + m.name}>
                  <button type="button" className="link" onClick={() => jump(id)}>Cell {order.indexOf(id) + 1}</button>: <Missing id={id} {...m} />
                </li>
              ))
            )}
          </ul>
        </section>
      )}
      {ghosts.length > 0 && (
        <section className="dock-section">
          <h3 className="group-name">Only in the kernel</h3>
          <p className="meta dock-lead">The kernel holds these, but no cell makes them now. Running the notebook from the top would not.</p>
          <ul className="missing">
            {ghosts.map((g) => (
              <li key={g.name}>
                <code>{g.name}</code>:{' '}
                {g.why === 'deleted' || !numbers.has(g.from) ? 'made by a cell that was deleted' : (
                  <>made by an earlier version of <button type="button" className="link" onClick={() => jump(g.from)}>cell {numbers.get(g.from)}</button></>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
