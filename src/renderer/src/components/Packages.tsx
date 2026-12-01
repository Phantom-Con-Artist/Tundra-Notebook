import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PackageMap } from '@shared/types'
import { guard } from '@renderer/lib/actions'
import { installName, rowsFor, type PackageRow, type Use } from '@renderer/lib/packages'
import { useDisciplineStore } from '@renderer/stores/discipline-store'
import { useActiveSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { useUiStore } from '@renderer/stores/ui-store'
import { CrossIcon } from './Icons'

const GROUPS: Array<{ use: Use; name: string; about: string }> = [
  { use: 'used', name: 'In use', about: 'imported by this notebook' },
  { use: 'needed', name: 'Needed by those', about: 'came with a package in use' },
  { use: 'idle', name: 'Not used here', about: 'installed, but nothing here needs it' }
]
const NO_MODULES: Record<string, string[]> = {}
const NO_ORDER: string[] = []

/** How the environment divides: what the notebook imports, what that needs, and the rest. */
function Share({ rows }: { rows: PackageRow[] }) {
  const count = (u: Use): number => rows.filter((r) => r.use === u).length
  return (
    <div className="share" role="img" aria-label={GROUPS.map((g) => `${count(g.use)} ${g.name.toLowerCase()}`).join(', ')}>
      <div className="share-bar">
        {GROUPS.map((g) => count(g.use) > 0 && <i key={g.use} data-use={g.use} style={{ flexGrow: count(g.use) }} />)}
      </div>
      <p className="share-key">
        {GROUPS.map((g) => (
          <span key={g.use}><i data-use={g.use} /> <b>{count(g.use)}</b> {g.name.toLowerCase()}</span>
        ))}
      </p>
    </div>
  )
}

function CellLinks({ ids }: { ids: string[] }) {
  const order = useNotebookStore((s) => s.doc?.cells)
  // What was read of the code may be a moment older than the cells
  const here = ids.filter((id) => order?.some((c) => c.id === id))
  return here.slice(0, 6).map((id, i) => (
    <span key={id}>
      {i > 0 && ', '}
      <button type="button" className="link" onClick={() => useUiStore.getState().select(id)}>cell {(order?.findIndex((c) => c.id === id) ?? -1) + 1}</button>
    </span>
  ))
}

export function Packages() {
  const session = useActiveSession()
  const remote = session?.remote
  const python = remote ? undefined : session?.pythonPath
  const sequence = useDisciplineStore((s) => s.snapshot?.sequence)
  const modules = sequence?.modules ?? NO_MODULES
  const order = sequence?.order ?? NO_ORDER
  const imports = [...new Set(Object.values(modules).flat())].sort().join()
  const [map, setMap] = useState<PackageMap | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [log, setLog] = useState('')
  const [open, setOpen] = useState<Record<Use, boolean>>({ used: true, needed: false, idle: false })
  const notebook = useNotebookStore((s) => `${s.doc?.id} ${s.doc?.filePath}`)
  const current = useRef(python)
  current.current = python
  const latest = useRef(0)

  /** Answers for an environment no longer shown are dropped. */
  const refresh = useCallback(async () => {
    if (!python) return
    const mine = ++latest.current
    const found = await guard(window.tundra.packageMap(python))
    if (found && mine === latest.current && current.current === python) setMap(found)
    // The files beside the notebook count too, so another notebook is asked about anew
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [python, notebook])
  useEffect(() => {
    setMap(null)
    setLog('')
    setQuery('')
    latest.current++
  }, [python, notebook])
  useEffect(() => {
    const t = setTimeout(() => void refresh(), 200)
    return () => clearTimeout(t)
  }, [refresh, imports])

  const rows = useMemo(() => (map ? rowsFor(map, modules, order) : []), [map, modules, order])
  const work = async (label: string, job: Promise<{ ok: boolean; output: string }>): Promise<void> => {
    setBusy(label)
    setLog('')
    const of = python
    const res = await guard(job)
    setBusy('')
    // Nothing of it is said about another environment
    if (current.current !== of) return
    if (res && !res.ok) setLog(res.output)
    if (res?.ok) setQuery('')
    await refresh()
  }
  const install = (names: string[]): void => {
    if (python && names.length && !busy) void work(`Installing ${names.join(', ')}`, window.tundra.installPackages(python, names))
  }
  const installMissing = async (module: string): Promise<void> => {
    const { name, sure } = installName(module)
    if (!sure) {
      const answer = await useUiStore.getState().ask({
        title: `Install ${name}?`,
        body: `The notebook imports ${module}. A package of the same name is only a guess, and a wrong guess can install something harmful. Check the name first.`,
        actions: [{ label: `Install ${name}`, value: 'yes' }]
      })
      if (answer !== 'yes') return
    }
    install([name])
  }
  const remove = async (p: PackageRow): Promise<void> => {
    const body =
      p.use === 'used'
        ? `${p.cells.length} ${p.cells.length === 1 ? 'cell imports' : 'cells import'} it and will stop working.`
        : p.use === 'needed'
          ? `${p.because.slice(0, 3).join(', ')} may stop working without it.`
          : 'Nothing in this notebook needs it. Other notebooks that share this environment may.'
    const answer = await useUiStore.getState().ask({ title: `Remove ${p.name}?`, body, actions: [{ label: 'Remove', value: 'yes', danger: true }] })
    if (answer === 'yes' && python) void work(`Removing ${p.name}`, window.tundra.uninstallPackages(python, [p.name]))
  }

  if (remote) return <p className="meta">This notebook runs on {remote}, so its packages are there. Use <code>%pip install</code> in a cell.</p>
  if (!python) return <p className="meta">Start a kernel to manage its packages.</p>
  const names = query.split(/[\s,]+/).filter(Boolean)
  const q = names.length === 1 ? names[0].toLowerCase() : ''
  const shown = q ? rows.filter((p) => p.name.toLowerCase().includes(q) || p.modules.some((m) => m.toLowerCase().includes(q))) : rows
  const installed = new Set(rows.map((r) => r.name.toLowerCase()))
  const canInstall = names.length > 0 && names.some((n) => !installed.has(n.toLowerCase()))
  return (
    <>
      <form className="pkg-form" onSubmit={(e) => { e.preventDefault(); install(names) }}>
        <input className="input" aria-label="Package name" placeholder="Find or install" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="button framed" disabled={!canInstall || Boolean(busy)}>Install</button>
      </form>
      {busy && <p className="meta dock-lead" role="status">{busy}</p>}
      {log && <pre className="out trace">{log}</pre>}
      {!map ? (
        <p className="meta" role="status">Reading the environment</p>
      ) : (
        <>
          {!q && <Share rows={rows} />}
          {!q && map.missing.length > 0 && (
            <section className="pkg-group">
              <h3 className="group-name say-error">Missing</h3>
              <ul>
                {map.missing.map((m) => {
                  const ids = order.filter((id) => modules[id]?.includes(m))
                  return (
                    <li key={m} className="pkg">
                      <span className="pkg-name"><b>{m}</b><span className="meta">imported in <CellLinks ids={ids} /></span></span>
                      <button type="button" className="button framed" disabled={Boolean(busy)} onClick={() => void installMissing(m)}>Install {installName(m).name}</button>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
          {GROUPS.map((g) => {
            const list = shown.filter((p) => p.use === g.use)
            if (!list.length) return null
            const expanded = q !== '' || open[g.use]
            return (
              <section key={g.use} className="pkg-group">
                <button type="button" className="pkg-title" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [g.use]: !o[g.use] }))}>
                  <i data-use={g.use} /> <b>{g.name}</b> <span className="meta">{list.length}, {g.about}</span>
                </button>
                {expanded && (
                  <ul>
                    {list.map((p) => (
                      <li key={p.name} className="pkg" title={p.summary}>
                        <span className="pkg-name">
                          <b>{p.name}</b>
                          <span className="meta">
                            {p.use === 'used' ? <CellLinks ids={p.cells} /> : p.use === 'needed' ? `for ${p.because.slice(0, 3).join(', ')}` : p.summary}
                          </span>
                        </span>
                        <span className="pkg-version">{p.version}</span>
                        <button type="button" className="icon" aria-label={`Remove ${p.name}`} title={`Remove ${p.name}`} disabled={Boolean(busy)} onClick={() => void remove(p)}><CrossIcon /></button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
          {q && shown.length === 0 && <p className="meta">Nothing installed matches. Press Enter to install {names.join(', ')}.</p>}
          {!q && map.local.length > 0 && <p className="meta dock-lead">Files beside the notebook: {map.local.join(', ')}.</p>}
        </>
      )}
    </>
  )
}
