import { useEffect, useMemo, useRef, useState } from 'react'
import type { KernelVariableInfo } from '@shared/types'
import type { VariableDetail } from '@shared/memory'
import { readable } from '@renderer/lib/actions'
import { KINDS, SORTS, sortVariables, variableRows, type Kind, type VariableRow, type VariableSort } from '@renderer/lib/variables'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useActiveSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { Chevron } from './Icons'

const NO_NAMES = {}
type Filter = Kind | 'all' | 'unused' | 'left'

function CellLinks({ ids }: { ids: string[] }) {
  const cells = useNotebookStore((s) => s.doc?.cells)
  const here = ids.filter((id) => cells?.some((c) => c.id === id))
  return here.slice(0, 8).map((id, i) => (
    <span key={id}>
      {i > 0 && ', '}
      <button type="button" className="link" onClick={() => useUiStore.getState().select(id)}>cell {(cells?.findIndex((c) => c.id === id) ?? -1) + 1}</button>
    </span>
  ))
}

/** A short bar beside a number: the same length always means the same count. */
function Count({ n, most, word }: { n: number; most: number; word: string }) {
  return (
    <span className="var-count" title={`${n} ${word}`}>
      <i style={{ width: `${most ? Math.max(n ? 8 : 0, (n / most) * 100) : 0}%` }} />
      <span>{n}</span>
      <span className="sr"> {word}</span>
    </span>
  )
}

/** Asked of the kernel only while it is open, and again after each run. */
function Details({ name }: { name: string }) {
  const runs = useNotebookStore((s) => s.runCount)
  const [d, setD] = useState<VariableDetail | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let live = true
    window.tundra.variableDetails([name]).then(
      ([found]) => {
        if (!live) return
        setD(found ?? null)
        setProblem('')
      },
      (err: unknown) => {
        if (!live) return
        setD(null)
        setProblem(readable(err))
      }
    )
    return () => {
      live = false
    }
  }, [name, runs])
  if (!d) return problem ? <p className="meta">{problem}</p> : null
  return (
    <div className="var-detail">
      {d.warnings.length > 0 && <p className="say-stale">{d.warnings.join(', ')}</p>}
      <dl>
        {d.facts.map(([k, x]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{x}</dd>
          </div>
        ))}
      </dl>
      {d.columns && d.columns.length > 0 && (
        <div className="var-columns" tabIndex={0} role="region" aria-label={`Columns of ${name}`}>
          <table>
            <thead>
              <tr><th>Column</th><th>Type</th><th>Missing</th><th>Min</th><th>Median</th><th>Max</th></tr>
            </thead>
            <tbody>
              {d.columns.map((c, i) => (
                <tr key={i}>
                  <th scope="row">{c.name}</th>
                  <td>{c.type}</td>
                  <td>{c.missing ? `${c.missingPercent}%` : c.missing === 0 ? 'none' : ''}</td>
                  <td>{c.min}</td>
                  <td title={c.low !== undefined ? `Quarter below ${c.low}, quarter above ${c.high}` : undefined}>{c.median}</td>
                  <td>{c.max}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {d.notes.map((n) => <p key={n} className="meta">{n}</p>)}
    </div>
  )
}

function Row({ v, most, open, toggle, fresh }: { v: VariableRow; most: { changes: number; uses: number }; open: boolean; toggle: () => void; fresh: boolean }) {
  return (
    <li className="var" data-kind={v.kind}>
      <button type="button" className="var-row" aria-expanded={open} onClick={toggle}>
        <span className="var-sign" title={KINDS[v.kind].name}><span aria-hidden="true">{KINDS[v.kind].sign}</span><span className="sr">{KINDS[v.kind].name}</span></span>
        <span className="var-name">
          <b>{v.name}</b>
          <span className="meta">{v.shape ? `${v.type} ${v.shape}` : v.type}{fresh && <span className="var-tag" data-tag="fresh">changed</span>}{v.leftOver && <span className="var-tag" data-tag="left">left over</span>}{v.unused && <span className="var-tag">unused</span>}</span>
        </span>
        <Count n={v.changes} most={most.changes} word={v.changes === 1 ? 'change' : 'changes'} />
        <Count n={v.readers.length} most={most.uses} word={v.readers.length === 1 ? 'cell uses it' : 'cells use it'} />
      </button>
      {!open && v.preview && <p className="var-preview">{v.preview}</p>}
      {open && (
        <div className="var-more">
          <Details name={v.name} />
          <pre className="diff diff-plain" tabIndex={0} aria-label={`Value of ${v.name}`}>{v.preview || v.type}</pre>
          <p className="meta">
            {v.ghost === 'deleted' ? (
              <span className="say-stale">Made by a cell that was deleted. Nothing in the notebook makes it now. </span>
            ) : v.ghost === 'edited' ? (
              <span className="say-stale">Made by an earlier version of <CellLinks ids={[v.madeBy!]} />, which no longer makes it. </span>
            ) : v.writers.length > 0 ? (
              <>Made or changed in <CellLinks ids={v.writers} />{v.madeBy && v.writers.length > 1 ? <>, last by <CellLinks ids={[v.madeBy]} /></> : null}. </>
            ) : (
              <span className="say-stale">No cell makes it now: it was left by code that was edited or deleted. </span>
            )}
            {v.readers.length > 0 ? <>Used by <CellLinks ids={v.readers} />.</> : 'No cell uses it.'}
          </p>
        </div>
      )}
    </li>
  )
}

/** What the kernel holds, and how each value lives in the notebook. */
export function Variables() {
  const runCount = useNotebookStore((s) => s.runCount)
  const session = useActiveSession()
  const names = useDisciplineStore((s) => s.snapshot?.sequence?.names ?? NO_NAMES)
  const kernel = useDisciplineStore((s) => s.snapshot?.kernel)
  const [vars, setVars] = useState<KernelVariableInfo[]>([])
  const [changed, setChanged] = useState<Set<string>>(new Set())
  const [sort, setSort] = useState<VariableSort>('recent')
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const before = useRef<Map<string, string> | null>(null)
  const idle = session?.kernelStatus === 'idle'

  useEffect(() => {
    setVars([])
    setChanged(new Set())
    before.current = null
  }, [session?.sessionId, session?.kernelPid])
  const due = useRef(true)
  useEffect(() => {
    due.current = true
  }, [runCount, session?.sessionId, session?.kernelPid])
  useEffect(() => {
    // Reading makes the kernel briefly busy, so it is asked once for each run
    if (!idle || !due.current) return
    due.current = false
    let live = true
    let told = false
    window.tundra
      .inspectVariables()
      .then((v) => {
        if (!live) return
        told = true
        // What the last run really changed, not what its code might have
        const now = new Map(v.map((x) => [x.name, `${x.type}${x.shape ?? ''}${x.preview}`]))
        const was = before.current
        if (was) setChanged(new Set(v.filter((x) => was.get(x.name) !== now.get(x.name)).map((x) => x.name)))
        before.current = now
        setVars(v)
      })
      .catch(() => {})
    return () => {
      live = false
      // An answer nobody took is asked for again
      if (!told) due.current = true
    }
  }, [idle, runCount, session?.sessionId, session?.kernelPid])

  const rows = useMemo(() => variableRows(vars, names, kernel), [vars, names, kernel])
  const alive = session && !['dead', 'disconnected'].includes(session.kernelStatus)
  if (!alive || !rows.length) return <p className="meta">Run a cell to see what the kernel holds.</p>

  const q = query.trim().toLowerCase()
  const fits = (v: VariableRow): boolean =>
    (filter === 'all' || (filter === 'unused' ? v.unused : filter === 'left' ? v.leftOver : v.kind === filter)) &&
    (!q || `${v.name} ${v.type} ${v.preview}`.toLowerCase().includes(q))
  const shown = sortVariables(rows.filter(fits), sort)
  const most = { changes: Math.max(...rows.map((r) => r.changes)), uses: Math.max(...rows.map((r) => r.readers.length)) }
  const filters: Array<[Filter, string, number]> = [
    ['all', 'All', rows.length],
    ...(Object.keys(KINDS) as Kind[]).map((k): [Filter, string, number] => [k, KINDS[k].name, rows.filter((r) => r.kind === k).length]),
    ['unused', 'Unused', rows.filter((r) => r.unused).length],
    ['left', 'Left over', rows.filter((r) => r.leftOver).length]
  ]
  return (
    <>
      <div className="pkg-form">
        <input className="input" type="search" aria-label="Find a variable" placeholder="Find" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="select"><select className="input" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as VariableSort)}>
          {SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select><Chevron /></span>
      </div>
      <div className="var-filters">
        {filters.filter(([, , n]) => n > 0).map(([id, label, n]) => (
          <button key={id} type="button" className="chip" data-kind={id} aria-pressed={filter === id} onClick={() => setFilter(filter === id ? 'all' : id)}>
            {id in KINDS && <span className="var-sign" data-small aria-hidden="true">{KINDS[id as Kind].sign}</span>} {label} <span className="meta">{n}</span>
          </button>
        ))}
      </div>
      <p className="var-head" aria-hidden="true"><span>Changes</span><span>Used by</span></p>
      <ul className="var-list">
        {shown.map((v) => (
          <Row key={v.name} v={v} most={most} open={open === v.name} toggle={() => setOpen(open === v.name ? null : v.name)} fresh={changed.has(v.name)} />
        ))}
      </ul>
      {shown.length === 0 && <p className="meta">No variable matches.</p>}
    </>
  )
}
