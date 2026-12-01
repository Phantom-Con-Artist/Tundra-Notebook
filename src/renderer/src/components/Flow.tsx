import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { CellRole, CellState } from '@shared/discipline'
import type { KernelVariableInfo } from '@shared/types'
import { buildFlow, lanes, layoutBand, ROLE_NAMES, type Band, type Flow, type FlowCell, type FlowSource, type Line } from '@renderer/lib/flow'
import { downstream, upstream } from '@renderer/lib/sequence'
import { setSize } from '@renderer/lib/panel-size'
import { useActiveSession } from '@renderer/stores/notebook-store'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Ring } from './Ring'
import { useSequence } from './Sequence'

/** A sign and a word for each, so nothing depends on its color. */
const ROLES: Record<CellRole, { sign: string; name: string; group: Group }> = {
  load: { sign: '↓', name: ROLE_NAMES.load, group: 'files' },
  save: { sign: '↑', name: ROLE_NAMES.save, group: 'files' },
  define: { sign: 'ƒ', name: ROLE_NAMES.define, group: 'define' },
  model: { sign: '△', name: ROLE_NAMES.model, group: 'model' },
  show: { sign: '◉', name: ROLE_NAMES.show, group: 'show' },
  work: { sign: '·', name: ROLE_NAMES.work, group: 'work' },
  check: { sign: '✓', name: ROLE_NAMES.check, group: 'work' },
  setup: { sign: '⌂', name: ROLE_NAMES.setup, group: 'work' }
}
type Group = 'files' | 'define' | 'model' | 'show' | 'work'
const GROUPS: Array<[Group, string]> = [['files', 'Files'], ['define', 'Define'], ['model', 'Model'], ['show', 'Show'], ['work', 'Work']]

/** Up to this many code cells, every band starts open. */
const ALL_OPEN = 24
const MAX_LIGHTS = 12
const NO_STATES: Record<string, { state: CellState }> = {}
const WORST: CellState[] = ['running', 'error', 'stale', 'queued', 'not_run', 'fresh']

const jump = (id: string): void => {
  useUiStore.getState().select(id)
}

/** Only what the picture depends on, so output that streams in draws nothing again. */
function useSources(): FlowSource[] {
  const flat = useNotebookStore(useShallow((s) => s.doc?.cells.flatMap((c) => [c.id, c.cell_type, c.source]) ?? []))
  return useMemo(() => Array.from({ length: flat.length / 3 }, (_, i) => ({ id: flat[i * 3], type: flat[i * 3 + 1] as FlowSource['type'], source: flat[i * 3 + 2] })), [flat])
}

/** What the kernel holds, for the words under the picture. Asked for once a run has ended. */
function useValues(): Map<string, KernelVariableInfo> {
  const session = useActiveSession()
  const runs = useNotebookStore((s) => s.runCount)
  const [values, setValues] = useState(new Map<string, KernelVariableInfo>())
  const idle = session?.kernelStatus === 'idle'
  useEffect(() => {
    setValues(new Map())
  }, [session?.sessionId, session?.kernelPid])
  const due = useRef(true)
  useEffect(() => {
    due.current = true
  }, [runs, session?.sessionId, session?.kernelPid])
  useEffect(() => {
    // Asking makes the kernel briefly busy, so it is asked once for each run
    if (!idle || !due.current) return
    due.current = false
    let live = true
    let told = false
    window.tundra.inspectVariables().then((v) => {
      if (!live) return
      told = true
      setValues(new Map((v ?? []).map((x) => [x.name, x])))
    }, () => {})
    return () => {
      live = false
      // An answer nobody took is asked for again
      if (!told) due.current = true
    }
  }, [idle, runs, session?.sessionId, session?.kernelPid])
  return values
}

/**
 * Cells that just ran well, for as long as their light travels. The run number tells,
 * since a short run may never be seen running.
 */
function useHandovers(states: Record<string, { state: CellState }>, notebook: string | undefined): Set<string> {
  const counts = useNotebookStore(useShallow((s) => s.doc?.cells.flatMap((c) => (c.execution_count === null ? [] : [`${c.execution_count} ${c.id}`])) ?? []))
  const seen = useRef<{ notebook: string | undefined; runs: Set<string> }>({ notebook: undefined, runs: new Set() })
  const [lit, setLit] = useState(new Set<string>())
  useEffect(() => {
    if (seen.current.notebook !== notebook) {
      seen.current = { notebook, runs: new Set(counts) }
      return
    }
    const done = counts.filter((c) => !seen.current.runs.has(c) && states[c.slice(c.indexOf(' ') + 1)]?.state === 'fresh')
    if (!done.length) return
    done.forEach((c) => seen.current.runs.add(c))
    const ids = done.map((c) => c.slice(c.indexOf(' ') + 1))
    setLit((s) => new Set([...s, ...ids]))
    setTimeout(() => setLit((s) => new Set([...s].filter((id) => !ids.includes(id)))), 1400)
  }, [counts, states, notebook])
  return lit
}

interface View {
  states: Record<string, { state: CellState }>
  old: ReadonlySet<string>
  on: string | null
  up: Set<string>
  down: Set<string>
  group: Group | null
  lit: Set<string>
}

const stateOf = (v: View, id: string): CellState => (v.old.has(id) ? 'stale' : (v.states[id]?.state ?? 'not_run'))
const partOf = (v: View, id: string): 'this' | 'needed' | 'fed' | undefined => (id === v.on ? 'this' : v.up.has(id) ? 'needed' : v.down.has(id) ? 'fed' : undefined)

function Card({ c, v, style, setHover }: { c: FlowCell; v: View; style: React.CSSProperties; setHover: (id: string | null) => void }) {
  const role = ROLES[c.role]
  const part = partOf(v, c.id)
  const state = stateOf(v, c.id)
  const dim = v.group ? role.group !== v.group : v.on !== null && !part
  return (
    <button
      type="button"
      className="flow-card"
      data-flow={c.id}
      data-group={role.group}
      data-part={part}
      data-state={state}
      data-dim={dim || undefined}
      aria-current={part === 'this' || undefined}
      aria-label={`cell ${c.number}, ${role.name}, ${state.replace('_', ' ')}: ${c.label}`}
      style={style}
      onClick={() => jump(c.id)}
      onPointerEnter={() => setHover(c.id)}
      onPointerLeave={() => setHover(null)}
      onFocus={() => setHover(c.id)}
      onBlur={() => setHover(null)}
    >
      <span className="flow-top">
        <Ring state={state} />
        <span className="flow-no">{c.number}</span>
        <span className="flow-sign" title={role.name} aria-hidden="true">{role.sign}</span>
        <span className="flow-role">{role.name}</span>
      </span>
      <span className="flow-label">{c.label}</span>
    </button>
  )
}

function Lines({ lines, v, hover, width, height }: { lines: Line[]; v: View; hover: string | null; width: number; height: number }) {
  const focus = hover ?? v.on
  const near = (l: Line): boolean => {
    if (hover) return l.from === hover || l.to === hover
    return v.on !== null && (l.from === v.on || l.to === v.on || (v.up.has(l.from) && (v.up.has(l.to) || l.to === v.on)) || ((v.down.has(l.from) || l.from === v.on) && v.down.has(l.to)))
  }
  const sorted = [...lines].sort((a, b) => Number(near(a)) - Number(near(b)))
  let lights = 0
  return (
    <svg className="flow-lines" width={width} height={height} aria-hidden="true">
      {sorted.map((l) => {
        const close = near(l)
        const label = focus !== null && (l.from === focus || l.to === focus)
        const drift = close && !hover && lights < MAX_LIGHTS && ++lights > 0
        return (
          <g key={`${l.from}-${l.to}`} data-status={l.status} data-near={close || undefined} data-dim={(focus !== null && !close) || undefined}>
            <path d={l.d} />
            {drift && <circle className="flow-drift" r="2.5" style={{ offsetPath: `path("${l.d}")` }} />}
            {v.lit.has(l.from) && <circle className="flow-pulse" r="4" style={{ offsetPath: `path("${l.d}")` }} />}
            {label && (
              <text x={l.mid.x} y={l.mid.y + 4} textAnchor="middle">
                {l.names.slice(0, 2).join(', ')}
                {l.names.length > 2 ? ` +${l.names.length - 2}` : ''}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

const BandView = memo(function BandView({ band, index, flow, open, toggle, width, v }: { band: Band; index: number; flow: Flow; open: boolean; toggle: (b: Band) => void; width: number; v: View }) {
  // Here and not above, so a pointer passing over draws one band again and not all
  const [hover, setHover] = useState<string | null>(null)
  const [notes, setNotes] = useState(false)
  const all = useMemo(() => [...band.cells, ...band.loose].sort((a, b) => a.number - b.number), [band])
  const placed = useMemo(() => (open && width > 0 ? layoutBand(band.cells, flow.links, width) : null), [band, flow.links, open, width])
  const byId = useMemo(() => new Map(band.cells.map((c) => [c.id, c])), [band])
  const states = all.map((c) => stateOf(v, c.id))
  const worst = WORST.find((s) => states.includes(s)) ?? 'not_run'
  const related = v.on === null ? 0 : all.filter((c) => partOf(v, c.id)).length
  const title = band.title || (flow.bands.length === 1 ? 'Notebook' : 'Start')
  return (
    <section className="flow-band" data-band={index} data-open={open || undefined} data-dim={(v.on !== null && related === 0) || undefined} aria-label={title}>
      <button type="button" className="flow-head" aria-expanded={open} onClick={() => toggle(band)}>
        <Ring state={worst} />
        <span className="sr">{worst.replace('_', ' ')}, </span>
        <span className="flow-title">{title}</span>
        {related > 0 && !open && <span className="meta">{related} related</span>}
        <span className="flow-ticks" aria-hidden="true">
          {all.slice(0, 20).map((c) => <i key={c.id} data-group={ROLES[c.role].group} data-part={partOf(v, c.id)} />)}
        </span>
        <span className="meta">{all.length}</span>
      </button>
      {band.ins.length > 0 && (
        <p className="flow-ins">
          {band.ins.slice(0, open ? 6 : 2).map((i) => (
            <button key={i.band} type="button" className="link" title={i.names.join(', ')} onClick={() => document.querySelector(`[data-band="${i.band}"]`)?.scrollIntoView({ block: 'center' })}>
              <code>{i.names.slice(0, 3).join(', ')}{i.names.length > 3 ? ` +${i.names.length - 3}` : ''}</code>
              <span>from {flow.bands[i.band].title || 'Start'}</span>
            </button>
          ))}
          {band.ins.length > (open ? 6 : 2) && <span className="meta">and {band.ins.length - (open ? 6 : 2)} more</span>}
        </p>
      )}
      {open && (
        <div className="flow-body">
          {placed && placed.nodes.length > 0 && (
            <div className="flow-stage" style={{ height: placed.height }}>
              <Lines lines={placed.edges} v={v} hover={hover} width={width} height={placed.height} />
              {placed.nodes.map((n) => <Card key={n.id} c={byId.get(n.id)!} v={v} setHover={setHover} style={{ transform: `translate(${n.x}px, ${n.y}px)`, width: n.w, height: n.h }} />)}
            </div>
          )}
          {(band.loose.length > 0 || band.notes.length > 0 || band.empty > 0) && (
            <div className="flow-rest">
              {band.loose.length > 0 && (
                <>
                  <span className="meta">On their own</span>
                  {band.loose.map((c) => (
                    <button key={c.id} type="button" className="flow-chip" data-flow={c.id} data-group={ROLES[c.role].group} data-part={partOf(v, c.id)} title={c.label} aria-current={partOf(v, c.id) === 'this' || undefined} aria-label={`cell ${c.number}, ${ROLES[c.role].name}, ${stateOf(v, c.id).replace('_', ' ')}: ${c.label}`} onClick={() => jump(c.id)}>
                      <Ring state={stateOf(v, c.id)} />
                      {c.number}
                      <span aria-hidden="true">{ROLES[c.role].sign}</span>
                    </button>
                  ))}
                </>
              )}
              {band.notes.length > 0 && (
                <button type="button" className="link meta" aria-expanded={notes} onClick={() => setNotes(!notes)}>
                  {band.notes.length} {band.notes.length === 1 ? 'note' : 'notes'}
                </button>
              )}
              {band.empty > 0 && <span className="meta">{band.empty} empty</span>}
              {notes && (
                <ul className="flow-notes">
                  {band.notes.map((n) => <li key={n.id}><button type="button" className="link" onClick={() => jump(n.id)}>{n.label}</button></li>)}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
})

/** Values that pass between bands, as lines in the margin. */
function Trunk({ flow, v, at }: { flow: Flow; v: View; at: number[] }) {
  if (at.length !== flow.bands.length || !flow.trunk.length) return null
  const lane = lanes(flow.trunk, 5)
  const bandOf = new Map(flow.bands.flatMap((b, i) => b.cells.map((c) => [c.id, i] as const)))
  const active = new Set(flow.links.filter((l) => (partOf(v, l.from) === 'this' || v.up.has(l.from) || v.down.has(l.from)) && (partOf(v, l.to) === 'this' || v.up.has(l.to) || v.down.has(l.to))).map((l) => `${bandOf.get(l.from)} ${bandOf.get(l.to)}`))
  const lit = new Set(flow.links.filter((l) => v.lit.has(l.from)).map((l) => `${bandOf.get(l.from)} ${bandOf.get(l.to)}`))
  return (
    <svg className="flow-trunk" aria-hidden="true">
      {flow.trunk.map((t, i) => {
        const [a, b] = [at[t.from], at[t.to]]
        const reach = 5 + lane[i] * 4.5
        const d = `M24 ${a}C${24 - reach} ${a} ${24 - reach} ${a} ${24 - reach} ${a + Math.min(14, (b - a) / 2)}V${b - Math.min(14, (b - a) / 2)}C${24 - reach} ${b} ${24 - reach} ${b} 24 ${b}`
        const key = `${t.from} ${t.to}`
        return (
          <g key={key} data-status={t.status} data-near={(v.on !== null && active.has(key)) || undefined} data-dim={(v.on !== null && !active.has(key)) || undefined}>
            <path d={d} strokeWidth={Math.min(3, 1 + t.names.length * 0.4)} />
            {lit.has(key) && <circle className="flow-pulse" r="4" style={{ offsetPath: `path("${d}")` }} />}
          </g>
        )
      })}
    </svg>
  )
}

/** In words, what the picture says about the selected cell. */
function Detail({ cell, flow, values }: { cell: FlowCell; flow: Flow; values: Map<string, KernelVariableInfo> }) {
  const all = new Map(flow.bands.flatMap((b) => [...b.cells, ...b.loose].map((c) => [c.id, c] as const)))
  const into = flow.links.filter((l) => l.to === cell.id)
  const out = flow.links.filter((l) => l.from === cell.id)
  const made = cell.makes.filter((n) => !n.startsWith('_')).slice(0, 6)
  return (
    <div className="flow-detail" aria-live="polite">
      <p>
        <b>cell {cell.number}</b> <span className="meta">{ROLES[cell.role].name}</span>
      </p>
      {into.length > 0 && <p className="meta">Takes {into.slice(0, 4).map((l, i) => <span key={l.from}>{i > 0 && ', '}<code>{l.names.slice(0, 3).join(', ')}</code> from <button type="button" className="link" onClick={() => jump(l.from)}>cell {all.get(l.from)?.number}</button></span>)}{into.length > 4 && ` and ${into.length - 4} more`}</p>}
      {made.length > 0 && (
        <p className="meta">
          Makes {made.map((n, i) => {
            const x = values.get(n)
            return <span key={n}>{i > 0 && ', '}<code>{n}</code>{x && ` ${x.type}${x.shape ? ` ${x.shape}` : ''}`}</span>
          })}
        </p>
      )}
      {out.length > 0 && <p className="meta">Feeds {out.slice(0, 6).map((l, i) => <span key={l.to}>{i > 0 && ', '}<button type="button" className="link" onClick={() => jump(l.to)}>cell {all.get(l.to)?.number}</button></span>)}{out.length > 6 && ` and ${out.length - 6} more`}</p>}
      {!into.length && !out.length && <p className="meta">It shares nothing with other cells{flow.importLinks > 0 ? ', apart from imports' : ''}.</p>}
    </div>
  )
}

/** The notebook as a picture of what flows where. It only shows: nothing here edits or runs. */
export function FlowPanel({ open = 'auto' }: { open?: 'auto' | 'all' | 'folded' }) {
  const sources = useDeferredValue(useSources())
  const sequence = useDeferredValue(useSequence())
  const states = useDisciplineStore((s) => s.snapshot?.states ?? NO_STATES) as Record<string, { state: CellState }>
  const oldMap = useDisciplineStore((s) => s.old)
  const selected = useUiStore((s) => s.selectedId)
  const notebook = useNotebookStore((s) => s.doc?.id)
  const flow = useMemo(() => buildFlow(sources, sequence), [sources, sequence])
  const values = useValues()
  const lit = useHandovers(states, notebook)
  const [group, setGroup] = useState<Group | null>(null)
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [at, setAt] = useState<number[]>([])

  const cells = useMemo(() => new Map(flow.bands.flatMap((b) => [...b.cells, ...b.loose].map((c) => [c.id, c] as const))), [flow])
  const on = selected !== null && cells.has(selected) ? selected : null
  const pruned = useMemo(() => ({ ...sequence, links: flow.links.map((l) => ({ ...l, certain: true })) }), [sequence, flow])
  const up = useMemo(() => (on ? upstream(pruned, on) : new Set<string>()), [pruned, on])
  const down = useMemo(() => (on ? downstream(pruned, on) : new Set<string>()), [pruned, on])
  const old = useMemo(() => new Set(oldMap.keys()), [oldMap])
  const present = new Set([...cells.values()].map((c) => ROLES[c.role].group))
  // A filter whose cells are gone has no button left to take it off
  const shownGroup = group && present.has(group) ? group : null
  const v = useMemo<View>(() => ({ states, old, on, up, down, group: shownGroup, lit }), [states, old, on, up, down, shownGroup, lit])

  const isOpen = (b: Band): boolean => (Object.hasOwn(chosen, b.id) ? chosen[b.id] : undefined) ?? (open !== 'auto' ? open === 'all' : cells.size <= ALL_OPEN || [...b.cells, ...b.loose].some((c) => c.id === on))
  const now = useRef(isOpen)
  now.current = isOpen
  const toggle = useCallback((b: Band) => {
    const next = !now.current(b)
    setChosen((c) => ({ ...c, [b.id]: next }))
  }, [])
  const openKey = flow.bands.map(isOpen).join()

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = (): void => {
      setWidth(Math.max(0, el.clientWidth - 28))
      const next = [...el.querySelectorAll<HTMLElement>('.flow-band')].map((b) => b.offsetTop + 18)
      setAt((now) => (now.length === next.length && now.every((y, i) => y === next[i]) ? now : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [flow, openKey])

  // The picture follows the notebook, without taking the focus
  useEffect(() => {
    if (on) box.current?.querySelector(`[data-flow="${CSS.escape(on)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [on, openKey])

  if (!flow.bands.length) return <p className="meta">Code cells appear here as a picture of what flows from one to another.</p>
  const everyOpen = flow.bands.every(isOpen)
  const focus = on ? cells.get(on) : undefined
  return (
    <div className="flow">
      <div className="flow-tools">
        <div className="flow-legend" role="group" aria-label="What cells do">
          {GROUPS.filter(([g]) => present.has(g)).map(([g, name]) => (
            <button key={g} type="button" className="chip" data-group={g} aria-pressed={shownGroup === g} onClick={() => setGroup(shownGroup === g ? null : g)}>
              <i aria-hidden="true" />
              {name}
            </button>
          ))}
        </div>
        {flow.bands.length > 1 && (
          <button type="button" className="chip" onClick={() => setChosen(Object.fromEntries(flow.bands.map((b) => [b.id, !everyOpen])))}>{everyOpen ? 'Close all' : 'Open all'}</button>
        )}
        <button type="button" className="chip" onClick={() => setSize('left', width > 480 ? null : 720)}>{width > 480 ? 'Narrow' : 'Widen'}</button>
      </div>
      <div className="flow-bands" ref={box}>
        <Trunk flow={flow} v={v} at={at} />
        {flow.bands.map((b, i) => (
          <BandView key={b.id} band={b} index={i} flow={flow} open={isOpen(b)} toggle={toggle} width={width} v={v} />
        ))}
      </div>
      <p className="meta flow-key">
        Solid: ran in this order. Dotted: from the code, not run yet. Amber: the first cell ran again later.
        {flow.importLinks > 0 && ` ${flow.importLinks} ${flow.importLinks === 1 ? 'link' : 'links'} that only carry imports ${flow.importLinks === 1 ? 'is' : 'are'} not drawn.`}
      </p>
      {focus && <Detail cell={focus} flow={flow} values={values} />}
    </div>
  )
}
