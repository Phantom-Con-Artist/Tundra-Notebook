import { useCallback, useEffect, useRef, useState } from 'react'
import type { CellVersion, DeletedCell } from '@shared/history'
import * as act from '@renderer/lib/actions'
import { duration } from '@renderer/lib/format'
import { ago } from '@renderer/lib/vault-view'
import { useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { CompareRuns } from './CompareRuns'
import { Diff } from './Diff'
import { Ring } from './Ring'

const REASON = { saved: 'Checkpoint', restored: 'Before a restore', deleted: 'Before it was deleted', agent: 'Before an agent edit' }

function say(v: CellVersion): string {
  if (v.kind === 'checkpoint') return REASON[v.reason ?? 'saved']
  const what = v.status === 'ok' ? 'Ran' : v.status === 'error' ? 'Failed' : v.status === 'running' ? 'Running' : 'Stopped'
  const took = v.durationMs != null && v.runs === 1 ? ` in ${duration(v.durationMs)}` : ''
  return `${what}${v.runs > 1 ? ` ${v.runs} times` : took}${v.author?.startsWith('mcp:') ? ', by an agent' : ''}`
}

/** Every version of one cell that can be put back. */
export function HistoryPanel() {
  const id = useUiStore((s) => s.selectedId)
  const cell = useNotebookStore((s) => (id ? s.cellsById.get(id) : undefined))
  const number = useNotebookStore((s) => (s.doc?.cells.findIndex((c) => c.id === id) ?? -1) + 1)
  const runs = useNotebookStore((s) => s.runCount)
  const count = useNotebookStore((s) => s.doc?.cells.length ?? 0)
  const docId = useNotebookStore((s) => s.doc?.id)
  const [versions, setVersions] = useState<CellVersion[]>([])
  const [deleted, setDeleted] = useState<DeletedCell[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [marked, setMarked] = useState<string | null>(null)
  const [pair, setPair] = useState<[CellVersion, CellVersion] | null>(null)
  const [show, setShow] = useState<string | null>(null)

  const latest = useRef(0)
  const refresh = useCallback(async (live: () => boolean = () => true) => {
    const mine = ++latest.current
    const [v, d] = await Promise.all([id ? window.tundra.cellVersions(id) : [], window.tundra.deletedCells()])
    // Answers about a cell that is no longer selected say nothing here
    if (!live() || mine !== latest.current || useUiStore.getState().selectedId !== id) return
    setVersions(v)
    setDeleted(d)
  }, [id])
  useEffect(() => {
    setOpen(null)
    setMarked(null)
    setPair(null)
    setVersions([])
  }, [id])
  useEffect(() => {
    let live = true
    const t = setTimeout(() => live && void refresh(() => live).catch(() => {}), 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [refresh, runs, count, docId, cell?.source])

  const then = (work: Promise<unknown>): void => void act.guard(work).then(() => refresh()).catch(() => {})
  const now = cell?.source ?? ''
  if (pair && id) return <CompareRuns cellId={id} before={pair[0]} after={pair[1]} close={() => setPair(null)} />
  const isRun = (v: CellVersion): boolean => v.kind === 'run' && v.status !== 'running'
  const compare = (v: CellVersion): void => {
    const other = versions.find((x) => x.id === marked)
    if (!other || other === v) return setMarked(other === v ? null : v.id)
    setPair(other.at < v.at ? [other, v] : [v, other])
    setMarked(null)
  }
  const good = versions.find((v) => v.status === 'ok' && v.code !== now)
  return (
    <>
      {cell ? (
        <>
          <p className="meta dock-lead">Cell {number}. Restoring keeps the code it replaces.</p>
          <div className="dock-acts">
            <button type="button" className="button framed" disabled={!good} title="The newest code that ran without an error" onClick={() => id && act.rollback(id)}>
              Roll back to last good run
            </button>
            <button type="button" className="button" onClick={() => id && act.checkpoint(id)}>Save checkpoint</button>
          </div>
          {versions.length === 0 && <p className="meta">Nothing kept yet. Each run of this cell is kept, and so is any code a restore or an agent replaces.</p>}
          <ul className="versions">
            {versions.map((v) => {
              const same = v.code === now
              const on = open === v.id
              return (
                <li key={v.id}>
                  <button type="button" className="version" aria-expanded={on} onClick={() => setOpen(on ? null : v.id)}>
                    <Ring state={v.kind === 'checkpoint' ? 'not_run' : v.status === 'ok' ? 'fresh' : v.status === 'running' ? 'running' : 'error'} />
                    <span className="grow">{marked === v.id && <b>Marked. </b>}{say(v)}{same && <span className="meta"> now</span>}</span>
                    <span className="meta">{ago(Date.parse(v.at))}</span>
                  </button>
                  {on && (
                    <div className="version-body">
                      <Diff before={now} after={v.code} />
                      <div className="dock-acts">
                      {isRun(v) && versions.filter(isRun).length > 1 && <button type="button" className="button framed" aria-pressed={marked === v.id} onClick={() => compare(v)}>{marked === v.id ? 'Open another run to compare' : marked ? 'Compare with the marked run' : 'Compare'}</button>}
                      {!same && <button type="button" className="button framed" onClick={() => id && then(window.tundra.restoreCell(id, v.id))}>Restore this version</button>}
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      ) : (
        <p className="meta">Select a cell to see its versions.</p>
      )}
      {deleted.length > 0 && (
        <section className="dock-section">
          <h3 className="group-name">Deleted cells</h3>
          <ul className="versions">
            {deleted.map((d) => (
              <li key={d.cellId}>
                <button type="button" className="version" aria-expanded={show === d.cellId} onClick={() => setShow(show === d.cellId ? null : d.cellId)}>
                  <code className="grow">{d.code.trim().split('\n')[0]}</code>
                  <span className="meta">{ago(Date.parse(d.at))}</span>
                </button>
                {show === d.cellId && (
                  <div className="version-body">
                    <pre className="diff diff-plain" tabIndex={0} aria-label="Deleted code">{d.code}</pre>
                    <button type="button" className="button framed" onClick={() => then(window.tundra.recoverCell(d.cellId).then(() => useUiStore.getState().select(d.cellId)))}>Put it back</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
