import { useEffect, useState } from 'react'
import { bytes, type KernelMemory } from '@shared/memory'
import { fileSize, type RemoteFolder } from '@shared/remote'
import * as act from '@renderer/lib/actions'
import { area, compactFor, line, measuresFor, points, type Measure } from '@renderer/lib/runtime'
import { runHealth } from '@renderer/lib/run-health'
import { useActiveSession, useNotebookStore } from '@renderer/stores/notebook-store'
import { KEEP_MS, useRuntimeStore, type Sample } from '@renderer/stores/runtime-store'
import { useUiStore } from '@renderer/stores/ui-store'

/** The same limits a running cell warns by. */
const memoryLevel = (last: Sample): string | undefined => {
  const { level } = runHealth({ now: last.at, startedAt: last.at, samples: [last] })
  return level === 'ok' ? undefined : level
}

const NONE: Sample[] = []
const SMALL = { w: 44, h: 16, span: 60_000 }

/** Small enough to live in the status bar; click for the whole picture. */
export function Meters({ sessionId }: { sessionId: string }) {
  const samples = useRuntimeStore((s) => s.samples[sessionId] ?? NONE)
  const open = useUiStore((s) => s.side === 'runtime')
  const away = useNotebookStore((s) => s.sessions.some((x) => x.sessionId === sessionId && x.remote))
  const last = samples.at(-1)
  if (!last || away) return null
  return (
    <button type="button" className="meters" aria-pressed={open} title="What this notebook's own processes use. Click for more" onClick={() => useUiStore.getState().toggleSide('runtime')}>
      {compactFor(last).map((m) => {
        const p = points(samples, m, SMALL.w, SMALL.h - 2, SMALL.span, last.at)
        return (
          <span key={m.id} className="meter" data-measure={m.id} data-level={m.id === 'ram' ? memoryLevel(last) : undefined}>
            <span>{m.name}</span>
            <svg width={SMALL.w} height={SMALL.h} aria-hidden="true">
              <path className="plot-area" d={area(p, SMALL.h)} transform="translate(0 1)" />
              <path className="plot-line" d={line(p)} transform="translate(0 1)" />
            </svg>
            <span className="meter-value">{m.say(m.value(last))}</span>
          </span>
        )
      })}
    </button>
  )
}

const BOX = { w: 300, h: 84 }

function Chart({ measure: m, samples }: { measure: Measure; samples: Sample[] }) {
  const [at, setAt] = useState<number | null>(null)
  const last = samples.at(-1)!
  const top = m.top(samples)
  const p = points(samples, m, BOX.w, BOX.h, KEEP_MS, last.at)
  const peak = samples.reduce((a, s) => (m.value(s) > m.value(a) ? s : a), last)
  const i = at === null ? null : p.reduce((best, [x], k) => (Math.abs(x - at) < Math.abs(p[best][0] - at) ? k : best), 0)
  const shown = i === null ? null : samples[samples.length - p.length + i]
  const ago = shown ? Math.round((last.at - shown.at) / 1000) : 0
  return (
    <section className="chart" aria-label={`${m.name}: now ${m.say(m.value(last))}, highest ${m.say(m.value(peak))} in the last three minutes`}>
      <header>
        <h3>{m.name}</h3>
        <span className="chart-now">{m.say(m.value(shown ?? last))}</span>
        <span className="meta">{shown ? (ago ? `${ago} s ago` : 'now') : `highest ${m.say(m.value(peak))}`}</span>
      </header>
      <svg
        viewBox={`0 0 ${BOX.w} ${BOX.h}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          setAt(((e.clientX - box.left) / box.width) * BOX.w)
        }}
        onPointerLeave={() => setAt(null)}
      >
        <path className="plot-grid" d={`M0 .5H${BOX.w}M0 ${BOX.h / 2}H${BOX.w}M0 ${BOX.h - 0.5}H${BOX.w}`} />
        <path className="plot-area" d={area(p, BOX.h)} />
        <path className="plot-line" d={line(p)} />
        {i !== null && p[i] && <path className="plot-cross" d={`M${p[i][0]} 0V${BOX.h}`} />}
      </svg>
      <footer>
        <span>3 min</span>
        <span>{m.about(shown ?? last)}</span>
        <span>top {m.say(top)}</span>
      </footer>
    </section>
  )
}

/** What the kernel itself says it holds, on this machine or another. */
function KernelHolds({ sessionId }: { sessionId: string }) {
  const runs = useNotebookStore((s) => s.runCount)
  const [m, setM] = useState<KernelMemory | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    window.tundra.kernelMemory().then((x) => live && setM(x), () => {})
    return () => {
      live = false
    }
  }, [sessionId, runs])
  if (!m) return null
  const free = async (): Promise<void> => {
    setBusy(true)
    const r = await act.guard(window.tundra.freeMemory())
    setBusy(false)
    if (!r) return
    setM(r.after)
    const gpu = r.before.devices.reduce((n, d) => n + d.reserved, 0) - r.after.devices.reduce((n, d) => n + d.reserved, 0)
    const ram = (r.before.ram ?? 0) - (r.after.ram ?? 0)
    const parts = [gpu > 0 && `${bytes(gpu)} of GPU memory`, ram > 1024 * 1024 && `${bytes(ram)} of RAM`].filter(Boolean)
    useNotebookStore.getState().inform(parts.length ? `Freed ${parts.join(' and ')}.` : 'There was nothing to free. What is held is in use by your variables.')
  }
  return (
    <section className="dock-section">
      <h3 className="group-name">Held by the kernel</h3>
      <dl className="holds">
        {m.ram !== null && <div><dt>RAM</dt><dd>{bytes(m.ram)}</dd></div>}
        {m.devices.map((d, i) => (
          <div key={i}>
            <dt>{d.name}{m.devices.length > 1 ? ` (cuda:${i})` : ''}</dt>
            <dd>{bytes(d.allocated)} in use, {bytes(Math.max(0, d.reserved - d.allocated))} cached, {bytes(d.free)} free of {bytes(d.total)}</dd>
          </div>
        ))}
      </dl>
      <div className="dock-acts">
        <button type="button" className="button framed" disabled={busy} title="Collects garbage and gives cached GPU memory back. Your variables stay." onClick={() => void free()}>Free unused memory</button>
      </div>
    </section>
  )
}

/** One folder on the other machine, as the kernel sees it. Asked again after each run, since cells write files. */
function FilesThere({ sessionId, machine }: { sessionId: string; machine: string }) {
  const runs = useNotebookStore((s) => s.runCount)
  // A running kernel cannot answer; it is asked once the run ends
  const working = useNotebookStore((s) => s.sessions.find((x) => x.sessionId === sessionId)?.kernelStatus === 'busy')
  const [path, setPath] = useState('')
  const [again, setAgain] = useState(0)
  const [folder, setFolder] = useState<RemoteFolder | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    if (working) return
    let live = true
    window.tundra.remoteFiles(path).then(
      (f) => {
        if (!live) return
        setFolder(f)
        setProblem('')
      },
      // What was shown stays; the failure is said above it
      (e: unknown) => live && setProblem(act.readable(e))
    )
    return () => {
      live = false
    }
  }, [sessionId, runs, path, again, working])
  const go = (to: string): void => {
    setProblem('')
    setPath(to)
  }
  return (
    <section className="dock-section files-there">
      <h3 className="group-name">Files on {machine}</h3>
      {folder && <p className="meta mono files-path" title={folder.path}>{folder.path}</p>}
      <p className="files-nav">
        {folder?.parent && <button type="button" className="link" onClick={() => go(folder.parent!)}>Up a folder</button>}
        {folder && folder.path !== folder.home && folder.home && <button type="button" className="link" onClick={() => go(folder.home)}>The kernel's folder</button>}
      </p>
      {problem && (
        <p className="meta" role="status">{problem} <button type="button" className="link" onClick={() => { setProblem(''); setAgain((n) => n + 1) }}>Ask again</button></p>
      )}
      {folder?.problem ? (
        <p className="meta" role="status">{folder.problem}</p>
      ) : !folder ? (
        !problem && <p className="meta" role="status">Asking {machine}</p>
      ) : !folder.entries?.length ? (
        <p className="meta">This folder is empty.</p>
      ) : (
        <>
          <ul className="files">
            {folder.entries.map((e) => (
              <li key={e.name} className="pkg">
                {e.dir ? (
                  <button type="button" className="link pkg-name" title={e.name} onClick={() => go(`${folder.path.replace(/\/$/, '')}/${e.name}`)}><b>{e.name}/</b></button>
                ) : (
                  <span className="pkg-name" title={e.name}>{e.name}</span>
                )}
                <span className="pkg-version">{e.size === null ? '' : fileSize(e.size)}</span>
              </li>
            ))}
          </ul>
          {(folder.more ?? 0) > 0 && <p className="meta">and {folder.more} more</p>}
        </>
      )}
    </section>
  )
}

/** Only this notebook's kernel and what it started; the rest of the machine is not here. */
export function RuntimePanel() {
  const session = useActiveSession()
  const samples = useRuntimeStore((s) => (session ? (s.samples[session.sessionId] ?? NONE) : NONE))
  const alive = session && !['dead', 'disconnected', 'starting'].includes(session.kernelStatus)
  if (session?.remote) {
    return (
      <>
        <p className="meta dock-lead">This notebook runs on {session.remote}. It is asked between cells; there is no live graph.</p>
        {alive && <KernelHolds key={session.sessionId} sessionId={session.sessionId} />}
        {alive && <FilesThere key={session.sessionId} sessionId={session.sessionId} machine={session.remote} />}
      </>
    )
  }
  const last = samples.at(-1)
  if (!alive || !last) return <p className="meta">Start a kernel to see what it uses.</p>
  return (
    <>
      <p className="meta dock-lead">
        This notebook's kernel{(last.processes ?? 1) > 1 ? ` and ${last.processes! - 1} ${last.processes === 2 ? 'process' : 'processes'} it started` : ''}, process {last.kernelPid}. Nothing else on the machine is counted.
      </p>
      {measuresFor(last).map((m) => <Chart key={m.id} measure={m} samples={samples} />)}
      {!last.gpuName && <p className="meta">No GPU was found.</p>}
      <KernelHolds key={session.sessionId} sessionId={session.sessionId} />
    </>
  )
}
